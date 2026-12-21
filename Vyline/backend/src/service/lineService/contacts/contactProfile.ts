/**
 * lineService/contacts/contactProfile.ts — プロフィール・連絡先: 相手プロフィール解決・友達追加。
 *
 * lineService/contacts.ts から挙動を変えずに切り出したもの。
 */

import type { LineProfile } from "@vyline/types";
import { getClient } from "../../../line/clientManager.js";
import {
  vylineGetProfile,
  vylineProfileNeedsRefresh,
  vylinePutProfile,
} from "../../../storage/vylineCache.js";
import { getStoredChats } from "../../../storage/chatStore.js";
import { NotLoggedInError, log, requireClient, withTimeout } from "../runtime.js";
import {
  buildProfileDetail,
  extractBackgroundUrl,
  fetchHomeProfileBackgroundUrl,
  lineProfileFromVyline,
  mapContactV3Like,
  pictureStatusToUrl,
  statusMessageText,
  userTypeToNum,
} from "./shared.js";
import type { ContactV3Like } from "./shared.js";
import {
  CONTACT_RPC_TIMEOUT_MS,
  contactProfileCache,
  contactProfileInflight,
  contactProfileMiss,
  groupProfileMiss,
} from "./cache.js";

export async function resolveUserContactV3Like(
  client: ReturnType<typeof requireClient>,
  targetMid: string,
  opts?: { skipV3?: boolean },
): Promise<ContactV3Like | null> {
  // getContactsV3 がハング/空で既に失敗した相手には再試行しない（別エンドポイントへ）
  if (!opts?.skipV3) {
    try {
      const res = await client.base.relation.getContactsV3({ mids: [targetMid] });
      const raw = res.responses?.[0] as ContactV3Like | undefined;
      if (raw?.targetUserMid) return raw;
    } catch (err) {
      log.debug({ targetMid, err }, "getContactsV3 failed, trying fallback");
    }
  }

  try {
    const res2 = await client.base.talk.getContactsV2({ mids: [targetMid] });
    const entry = res2.contacts?.[targetMid];
    if (entry) {
      const e = entry as {
        displayName?: string;
        displayNameOverridden?: string;
        pictureStatus?: string;
        statusMessage?: string;
      };
      const profileName = e.displayName ?? e.displayNameOverridden ?? "";
      const pictureStatus = e.pictureStatus ?? "";
      const statusMessage = e.statusMessage ?? "";
      // 名前/アイコン等が空の entry（userStatus のみ）は成功扱いせず次へ
      if (profileName || pictureStatus || statusMessage) {
        return {
          targetUserMid: targetMid,
          targetProfileDetail: buildProfileDetail({
            profileName,
            pictureStatus,
            statusMessage,
          }),
        };
      }
    }
  } catch (err) {
    log.debug({ targetMid, err }, "getContactsV2 failed, trying fallback");
  }

  try {
    const res = await client.base.relation.getTargetProfiles({
      request: {
        targetUsers: [{ targetUserMid: targetMid }],
        syncReason: "INTERNAL",
      },
    });
    const raw = res.responses?.[0];
    if (raw?.targetUserMid) {
      const pd = raw.targetProfileDetail;
      const out: ContactV3Like = {
        targetUserMid: raw.targetUserMid,
        targetProfileDetail: buildProfileDetail({
          profileName: pd?.profileName ?? "",
          pictureStatus: pd?.pictureStatus ?? "",
          profileId: pd?.profileId ?? "",
          statusMessage: statusMessageText(pd?.statusMessage),
        }),
      };
      const ut = userTypeToNum((raw as { userType?: unknown }).userType);
      if (ut != null) out.userType = ut;
      return out;
    }
  } catch (err) {
    log.debug({ targetMid, err }, "getTargetProfiles failed, trying fallback");
  }

  try {
    const contact = await client.base.talk.getContact({ mid: targetMid });
    if (contact?.mid) {
      return {
        targetUserMid: contact.mid,
        targetProfileDetail: buildProfileDetail({
          profileName: contact.displayNameOverridden || contact.displayName || "",
          pictureStatus: contact.pictureStatus ?? "",
          statusMessage: contact.statusMessage ?? "",
        }),
      };
    }
  } catch {
    // "no contact" は通常（非接触メンバー）。静かに次へ。
  }

  return null;
}

/**
 * 相手のプロフィール取得 (アイコン URL など)。
 * GetContactV3Response 構造:
 *   targetUserMid
 *   targetProfileDetail.{ profileName, pictureStatus, profileId }
 *   friendDetail.user.overriddenName  (友達リネーム)
 */
export async function fetchContactProfile(
  accountId: string,
  targetMid: string,
): Promise<LineProfile | null> {
  const cacheKey = `${accountId}:${targetMid}`;

  const stale = contactProfileCache.peek(cacheKey);
  const fresh = contactProfileCache.get(cacheKey);
  if (fresh) {
    if (targetMid.startsWith("u") && !fresh.backgroundUrl) {
      const next = { ...fresh };
      try {
        const bg = await fetchHomeProfileBackgroundUrl(accountId, targetMid);
        if (bg) {
          next.backgroundUrl = bg;
          contactProfileCache.set(cacheKey, next);
          return next;
        }
      } catch {
        /* optional */
      }
    }
    return fresh;
  }

  // 直近で解決失敗した相手は短時間スキップ（同じ遅い RPC チェーンを繰り返さない）
  if (contactProfileMiss.has(cacheKey)) {
    return stale ?? null;
  }

  // 同一 MID への並行呼び出しは 1 本の in-flight にまとめる（フロントの複数経路が同時に叩いても 1 回の RPC）
  return contactProfileInflight.dedup(cacheKey, async (): Promise<LineProfile | null> => {
    // Vyline ディスクキャッシュ（起動直後の mid 生出し回避）
    const vylineHit = await vylineGetProfile(accountId, targetMid);
    if (vylineHit && !vylineProfileNeedsRefresh(vylineHit)) {
      const profile = lineProfileFromVyline(vylineHit);
      if (targetMid.startsWith("u") && !profile.backgroundUrl) {
        try {
          const bg = await fetchHomeProfileBackgroundUrl(accountId, targetMid);
          if (bg) profile.backgroundUrl = bg;
        } catch {
          /* optional */
        }
      }
      contactProfileCache.set(cacheKey, profile);
      return profile;
    }

    try {
      // バックグラウンドキューに載せると profile/履歴と渋滞するので即時 + 短 timeout
      const profile = await withTimeout(
        fetchContactProfileInner(accountId, targetMid),
        CONTACT_RPC_TIMEOUT_MS,
        "fetchContactProfile",
      );
      if (profile) {
        contactProfileCache.set(cacheKey, profile);
        contactProfileMiss.delete(cacheKey);
        const put: {
          mid: string;
          displayName: string;
          thumbnailUrl?: string;
          statusMessage?: string;
          musicProfile?: string;
          birthday?: string;
          backgroundUrl?: string;
          phoneticName?: string;
        } = {
          mid: profile.mid,
          displayName: profile.displayName,
          statusMessage: profile.statusMessage,
          musicProfile: profile.musicProfile,
          phoneticName: profile.phoneticName,
        };
        if (profile.thumbnailUrl) put.thumbnailUrl = profile.thumbnailUrl;
        if (profile.birthday?.display) put.birthday = profile.birthday.display;
        if (profile.backgroundUrl) put.backgroundUrl = profile.backgroundUrl;
        void vylinePutProfile(accountId, put);
        return profile;
      }
      contactProfileMiss.set(cacheKey, true);
      return stale ?? null;
    } catch (err) {
      log.debug(
        { accountId, targetMid, err: err instanceof Error ? err.message : String(err) },
        "fetchContactProfile timed out — using cache if any",
      );
      contactProfileMiss.set(cacheKey, true);
      if (vylineHit) {
        return lineProfileFromVyline(vylineHit);
      }
      return stale ?? null;
    }
  });
}

async function fetchContactProfileInner(
  accountId: string,
  targetMid: string,
): Promise<LineProfile | null> {
  const client = requireClient(accountId);
  try {
    if (targetMid.startsWith("u")) {
      const raw = await resolveUserContactV3Like(client, targetMid);
      if (!raw) return null;
      const profile = mapContactV3Like(raw, targetMid);
      // getProfile / contact raw に背景が入ることがあるのでまずそこを優先する。
      const rawBackground = extractBackgroundUrl(raw);
      if (rawBackground) profile.backgroundUrl = rawBackground;

      // プロフィール背景は homeProfile API も別途試す（失敗許容の保険）
      try {
        const bg = await fetchHomeProfileBackgroundUrl(accountId, targetMid);
        if (bg) profile.backgroundUrl = bg;
      } catch {
        /* optional */
      }
      return profile;
    }

    // 退出・キック済みグループは getChat が壊れた応答を返すことがある
    if (groupProfileMiss.has(`${accountId}:${targetMid}`)) {
      const cached = await vylineGetProfile(accountId, targetMid);
      return cached ? lineProfileFromVyline(cached) : null;
    }

    // まずローカル chats / Vyline から（RPC 渋滞を避ける）
    try {
      const localChats = await getStoredChats(accountId);
      const hit = localChats.find((c) => c.mid === targetMid);
      if (hit?.name || hit?.thumbnailUrl) {
        return {
          mid: targetMid,
          displayName: hit.name || targetMid,
          thumbnailUrl: hit.thumbnailUrl ?? "",
          pictureStatus: "",
          statusMessage: "",
          userid: "",
          profileId: "",
          phoneticName: "",
          picturePath: "",
          musicProfile: "",
          videoProfile: "",
        };
      }
    } catch {
      /* continue */
    }

    // グループ/ルーム
    const chat = await withTimeout(
      client.getChat(targetMid),
      Math.min(CONTACT_RPC_TIMEOUT_MS, 2000),
      "getChat.profile",
    );
    if (!chat?.raw || !(chat.raw as { chatMid?: string }).chatMid) {
      groupProfileMiss.add(`${accountId}:${targetMid}`);
      return null;
    }
    const rawChat = chat.raw as unknown as Record<string, unknown>;
    const ps = String(rawChat.pictureStatus ?? "");
    const thumbnailUrl = pictureStatusToUrl(ps) ?? "";
    return {
      mid: String(rawChat.chatMid ?? targetMid),
      displayName: String(chat.name ?? ""),
      thumbnailUrl,
      pictureStatus: ps,
      statusMessage: "",
      userid: "",
      profileId: "",
      phoneticName: "",
      picturePath: "",
      musicProfile: "",
      videoProfile: "",
    } as LineProfile;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (targetMid.startsWith("c") || targetMid.startsWith("r")) {
      groupProfileMiss.add(`${accountId}:${targetMid}`);
    }
    // タイムアウト・未参加は DEBUG（WARN 連打しない）
    if (
      msg.includes("timed out") ||
      msg.includes("Timeout") ||
      msg.includes("chatMid") ||
      msg.includes("NOT_AUTHORIZED") ||
      msg.includes("NOT_FOUND")
    ) {
      log.debug({ accountId, targetMid, err: msg }, "fetchContactProfile skipped");
    } else {
      log.debug({ accountId, targetMid, err: msg }, "fetchContactProfile failed");
    }
    return null;
  }
}

/** MID を使ってLINEの友だち追加を依頼する。 */
export async function addFriendByMid(
  accountId: string,
  mid: string,
  reference?: string,
): Promise<void> {
  if (!/^u[0-9a-f]{32}$/i.test(mid)) throw new Error("ユーザーMIDが正しくありません");
  const client = getClient(accountId);
  if (!client) throw new NotLoggedInError(accountId);
  await client.base.relation.addFriendByMid({
    mid,
    ...(reference ? { reference } : {}),
    trackingMetaType: 5,
  });
}

/** グループメンバー mid 一覧 — TalkService_getChats(withMembers) */
