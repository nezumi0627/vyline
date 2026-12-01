/**
 * lineService/contacts.ts — プロフィール・連絡先。
 * 自分/友人/メンバーのプロフィール解決、premium 判定、好友追加・rename/delete。
 */

import type { LineProfile, LineBirthday } from "@vyline/types";
import { AuthService } from "../../auth/mod.js";
import { LINEStruct } from "@vyline/protocol/stack/thrift";
import { getClient, runTalkRpcImmediate } from "../../line/clientManager.js";
import {
  vylineGetGroup,
  vylineGetProfile,
  vylineGetProfiles,
  vylineGroupNeedsRefresh,
  vylineLoadCache,
  vylineProfileNeedsRefresh,
  vylinePutGroup,
  vylinePutProfile,
  vylinePutProfiles,
} from "../../storage/vylineCache.js";
import { updateSessionMeta } from "../../storage/tokenStore.js";
import type { ProfileUpdateInput, ContactRenameInput } from "@vyline/protocol";
import { wrapSession } from "@vyline/protocol";
import { getStoredChats } from "../../storage/chatStore.js";
import {
  NotLoggedInError,
  READ_MEMBERS_TIMEOUT_MS,
  assertChatUnlocked,
  deleteAccountPrefixed,
  log,
  myMidCache,
  requireClient,
  setBoundedCacheEntry,
  withTimeout,
} from "./runtime.js";
import { chatsCache, invalidateMessageBoxesCache } from "./chatCache.js";

/**
 * LINE の pictureStatus (ハッシュ文字列) をアイコン URL に変換する。
 * 空・未設定なら null を返す。
 * すでに https:// で始まる場合はそのまま返す。
 */
export function pictureStatusToUrl(s: string | undefined | null): string | null {
  if (!s || s.trim() === "") return null;
  if (s.startsWith("https://") || s.startsWith("http://")) return s;
  const cleaned = s.startsWith("/") ? s.slice(1) : s;
  return `https://profile.line-scdn.net/${cleaned}`;
}

/** プロフィール背景（OBS myhome / cover） */
function backgroundObjToUrl(objId: string | undefined | null): string | null {
  if (!objId || !String(objId).trim()) return null;
  const s = String(objId).trim();
  if (s.startsWith("https://") || s.startsWith("http://")) return s;
  return `https://obs.line-apps.com/r/myhome/h/${s}`;
}

// ─── プロフィール背景（他ユーザー）────────────────

/** home/profile から背景 URL を抽出するキー候補 */
const HOME_BACKGROUND_KEYS = [
  "backgroundUrl",
  "backgroundURL",
  "background",
  "bgUrl",
  "bgURL",
  "coverUrl",
  "coverImageUrl",
  "homeBackgroundUrl",
  "profileBackgroundUrl",
] as const;

/** home/profile レスポンス内を再帰走査して背景画像 URL を探す（防御的） */
function extractBackgroundUrl(value: unknown, depth = 0): string | null {
  if (depth > 12 || value == null) return null;
  if (typeof value === "string") {
    const s = value.trim();
    if (/^\/(?:myhome|mh|hm)\//i.test(s)) {
      return `https://obs.line-scdn.net${s}`;
    }
    if (/^[a-z0-9_-]{8,}$/i.test(s) && !s.includes(" ")) {
      const maybe = backgroundObjToUrl(s);
      if (maybe) return maybe;
    }
    if (
      /^https?:\/\//i.test(s) &&
      (s.includes("myhome") ||
        s.includes("line-scdn.net") ||
        /\.(png|jpe?g|webp|gif)(\?|$)/i.test(s))
    ) {
      return s;
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = extractBackgroundUrl(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const key of HOME_BACKGROUND_KEYS) {
      const v = obj[key];
      if (typeof v === "string" && /^https?:\/\//i.test(v.trim())) {
        return v.trim();
      }
      const nested = extractBackgroundUrl(v, depth + 1);
      if (nested) return nested;
    }
    for (const [, v] of Object.entries(obj)) {
      const hit = extractBackgroundUrl(v, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

const homeBackgroundCache = new Map<string, { at: number; url: string }>();

const HOME_BACKGROUND_CACHE_MS = 30 * 60 * 1000; // 30 分

const HOME_BACKGROUND_RPC_TIMEOUT_MS = 6_000;

/**
 * 相手のプロフィール背景（カバー画像）URL を取得する。
 *
 * 実データは HOME チャネルの home/cover API が正解（live-verified 2026-08-21）:
 *   GET gw.line.naver.jp/hm/api/v1/home/cover.json?homeId=<mid>
 *   ヘッダ X-Line-ChannelToken = issueChannelToken(HOME).channelAccessToken
 * レスポンス:
 *   { code:0, result:{ coverObsInfo:{ objectId, obsNamespace:"c", serviceName:"myhome" }, isDefaultCover:false } }
 * 画像 URL: https://obs.line-apps.com/r/myhome/<obsNamespace>/<objectId>
 *
 * 注: ルーティングは MYHOME_RENEWAL(/hm)。HOMEAPI(/ma) や MYHOME(/mh) は 401/404 になる。
 * チャネルトークンは voom.call("HOME", ...) が自動で発行する(channelAccessToken を使用)。
 * 失敗時は null（タイムアウト・権限なし・未設定などは静かに握りつぶす）。
 */
async function fetchHomeProfileBackgroundUrl(
  accountId: string,
  targetMid: string,
): Promise<string | null> {
  if (!targetMid.startsWith("u")) return null;
  const key = `${accountId}:${targetMid}`;
  const cached = homeBackgroundCache.get(key);
  if (cached && Date.now() - cached.at < HOME_BACKGROUND_CACHE_MS) {
    return cached.url || null;
  }
  try {
    const client = requireClient(accountId);
    const res = await withTimeout(
      client.voom.call("HOME", {
        routing: "MYHOME_RENEWAL",
        path: `/api/v1/home/cover.json?homeId=${encodeURIComponent(targetMid)}`,
      }),
      HOME_BACKGROUND_RPC_TIMEOUT_MS,
      "homeCover",
    );
    const result = (res as { result?: unknown }).result as
      | {
          coverObsInfo?: { objectId?: string; obsNamespace?: string };
          isDefaultCover?: boolean;
        }
      | null
      | undefined;
    const info = result?.coverObsInfo;
    // isDefaultCover=true は LINE の既定カバー（未設定）とみなし表示しない
    if (info?.objectId && result?.isDefaultCover !== true) {
      const ns = info.obsNamespace || "c";
      const url = `https://obs.line-apps.com/r/myhome/${ns}/${info.objectId}`;
      setBoundedCacheEntry(homeBackgroundCache, key, { at: Date.now(), url }, 512);
      return url;
    }
    setBoundedCacheEntry(homeBackgroundCache, key, { at: Date.now(), url: "" }, 512);
    return null;
  } catch (err) {
    log.debug({ accountId, targetMid, err }, "home cover background fetch failed");
    setBoundedCacheEntry(homeBackgroundCache, key, { at: Date.now(), url: "" }, 512);
    return null;
  }
}

function formatBirthdayDisplay(b: {
  year?: string;
  day?: string;
  yearEnabled?: boolean;
  dayEnabled?: boolean;
}): LineBirthday | null {
  const dayRaw = (b.day ?? "").replace(/[^0-9]/g, "");
  if (dayRaw.length < 4 && !(b.dayEnabled ?? true)) return null;
  if (dayRaw.length < 4) return null;
  const mm = dayRaw.slice(0, 2);
  const dd = dayRaw.slice(2, 4);
  const year = (b.year ?? "").replace(/[^0-9]/g, "").slice(0, 4);
  const yearOn = b.yearEnabled ?? Boolean(year);
  const display =
    yearOn && year.length === 4
      ? `${year}年${Number(mm)}月${Number(dd)}日`
      : `${Number(mm)}月${Number(dd)}日`;
  const out: LineBirthday = {
    day: `${mm}${dd}`,
    display,
    yearEnabled: yearOn,
    dayEnabled: b.dayEnabled ?? true,
  };
  if (yearOn && year) out.year = year;
  return out;
}

// ─── myMid / profile cache ────────────────────
// encryptE2EEMessage は client.profile?.mid を参照するため、
// 送信前に getProfile() を呼んで client.profile をセットしておく必要がある。

const CONTACT_PROFILE_CACHE_MS = Number(process.env.VYLINE_CONTACT_CACHE_MS ?? 300_000);

/** getContactsV3 は混雑時に遅い。短すぎるとチャンク全滅 → 個人取得の嵐になる */
const CONTACT_RPC_TIMEOUT_MS = Number(process.env.VYLINE_CONTACT_RPC_TIMEOUT_MS ?? 8_000);

const CONTACT_BATCH_CHUNK = Number(process.env.VYLINE_CONTACT_BATCH_CHUNK ?? 4);

const CONTACT_INDIVIDUAL_TIMEOUT_MS = Number(
  process.env.VYLINE_CONTACT_INDIVIDUAL_TIMEOUT_MS ?? 2_500,
);

const MY_PROFILE_CACHE_MS = Number(process.env.VYLINE_MY_PROFILE_CACHE_MS ?? 120_000);

const MY_PROFILE_RPC_TIMEOUT_MS = Number(process.env.VYLINE_MY_PROFILE_RPC_TIMEOUT_MS ?? 10_000);

/** getChat が失敗したグループ（退出済み等）— セッション中は再試行しない */
export const groupProfileMiss = new Set<string>();

const contactProfileCache = new Map<string, { at: number; profile: LineProfile }>();

/** 同一 MID への並行 contact RPC を 1 本にまとめる（フロント複数経路が同時に叩いても RPC チェーンは 1 回） */
const contactProfileInflight = new Map<string, Promise<LineProfile | null>>();

/** 解決失敗 MID を短時間スキップ（公式アカウント等で毎回 getContactsV3→V2→getTargetProfiles の遅い連鎖を繰り返さない） */
const CONTACT_PROFILE_MISS_MS = Number(process.env.VYLINE_CONTACT_MISS_CACHE_MS ?? 60_000);

const contactProfileMiss = new Map<string, number>();

const myProfileCache = new Map<string, { at: number; profile: LineProfile }>();

type PremiumStatus = {
  active: boolean;
  planType?: string | number;
  validUntil?: number;
  onFreeTrial?: boolean;
  willExpire?: boolean;
};

const premiumStatusCache = new Map<string, { at: number; premium: PremiumStatus }>();

const PREMIUM_STATUS_CACHE_MS = Number(process.env.VYLINE_PREMIUM_STATUS_CACHE_MS ?? 10 * 60_000);

class ProtectedContactDeleteError extends Error {
  readonly code = "PROTECTED_CONTACT_DELETE";

  constructor() {
    super("この友だちは保護対象のため削除できません");
    this.name = "ProtectedContactDeleteError";
  }
}

export async function fetchPremiumStatus(accountId: string): Promise<PremiumStatus> {
  const now = Date.now();
  const cached = premiumStatusCache.get(accountId);
  if (cached && now - cached.at < PREMIUM_STATUS_CACHE_MS) {
    return cached.premium;
  }

  const client = requireClient(accountId);
  let premium: PremiumStatus = { active: false };
  try {
    const status = (await client.base.request.request(
      LINEStruct.getPremiumStatus_args({ req: {} as never }),
      "getPremiumStatus",
      4,
      true,
      "/EXT/line-premium/common/thrift/status",
    )) as {
      active?: boolean;
      planType?: string | number;
      validUntil?: number | bigint;
      onFreeTrial?: boolean;
      willExpire?: boolean;
    };
    premium = {
      active: Boolean(status?.active),
      onFreeTrial: Boolean(status?.onFreeTrial),
      willExpire: Boolean(status?.willExpire),
    };
    if (status?.planType != null) premium.planType = status.planType;
    if (status?.validUntil != null) premium.validUntil = Number(status.validUntil);
  } catch (err) {
    log.debug(
      { accountId, err: err instanceof Error ? err.message : String(err) },
      "getPremiumStatus failed",
    );
  }

  setBoundedCacheEntry(premiumStatusCache, accountId, { at: Date.now(), premium }, 32);
  void updateSessionMeta(accountId, { premium });
  return premium;
}

/** 自分のプロフィール取得（メモリ / base.profile / Vyline 優先、RPC は短タイムアウト） */
export async function fetchProfile(accountId: string): Promise<LineProfile> {
  // Refresh token before making profile requests to ensure it's valid
  await AuthService.tryRefreshToken(accountId);

  const now = Date.now();
  const mem = myProfileCache.get(accountId);
  if (mem && now - mem.at < MY_PROFILE_CACHE_MS) {
    if (mem.profile.premium) return mem.profile;
    const premium =
      premiumStatusCache.get(accountId)?.premium ?? (await fetchPremiumStatus(accountId));
    const next = { ...mem.profile, premium };
    setBoundedCacheEntry(myProfileCache, accountId, { at: mem.at, profile: next }, 32);
    return next;
  }

  const client = requireClient(accountId);

  const mapRaw = (
    raw: {
      mid?: string;
      userid?: string;
      displayName?: string;
      phoneticName?: string;
      pictureStatus?: string;
      picturePath?: string;
      statusMessage?: string;
      musicProfile?: string;
      videoProfile?: string;
      profileId?: string;
      backgroundUrl?: string;
    },
    birthday: LineBirthday | null = null,
    premium: PremiumStatus | null = null,
  ): LineProfile => {
    // ふりがな / profileId / pictureStatus / birthday は backend で保持しておく。
    // 現在の UI では出さないが、将来の再表示やデバッグ用にレスポンス形は残す。
    const pictureStatus = String(raw.pictureStatus ?? raw.picturePath ?? "");
    const thumbnailUrl = pictureStatusToUrl(pictureStatus) ?? "";
    const out: LineProfile = {
      mid: String(raw.mid ?? ""),
      userid: String(raw.userid ?? ""),
      displayName: String(raw.displayName ?? ""),
      phoneticName: String(raw.phoneticName ?? ""),
      pictureStatus,
      thumbnailUrl,
      statusMessage: String(raw.statusMessage ?? ""),
      picturePath: String(raw.picturePath ?? ""),
      musicProfile: String(raw.musicProfile ?? ""),
      videoProfile: String(raw.videoProfile ?? ""),
      profileId: String(raw.profileId ?? ""),
      // getProfile の Profile には背景が無い。extractBackgroundUrl は mid などの英数字を
      // 背景の objectId と取り違えて存在しない URL を作るので、ここでは使わない（背景は下で home から取る）
      backgroundUrl: raw.backgroundUrl || undefined,
      birthday,
      ...(premium ? { premium } : {}),
    };
    return out;
  };

  // ログイン時に載っている base.profile で即返す（RPC 待ちを避ける）
  const baseProf = client.base.profile as
    | {
        mid?: string;
        userid?: string;
        displayName?: string;
        phoneticName?: string;
        pictureStatus?: string;
        picturePath?: string;
        statusMessage?: string;
        musicProfile?: string;
        videoProfile?: string;
        profileId?: string;
      }
    | undefined;

  const persistAndReturn = (out: LineProfile): LineProfile => {
    if (out.mid) {
      setBoundedCacheEntry(myMidCache, accountId, out.mid, 32);
      setBoundedCacheEntry(myProfileCache, accountId, { at: Date.now(), profile: out }, 32);
      const put: {
        mid: string;
        displayName: string;
        thumbnailUrl?: string;
        statusMessage?: string;
        musicProfile?: string;
        birthday?: string;
        phoneticName?: string;
        backgroundUrl?: string;
      } = {
        mid: out.mid,
        displayName: out.displayName,
        statusMessage: out.statusMessage,
        musicProfile: out.musicProfile,
        phoneticName: out.phoneticName,
      };
      if (out.thumbnailUrl) put.thumbnailUrl = out.thumbnailUrl;
      if (out.birthday?.display) put.birthday = out.birthday.display;
      if (out.backgroundUrl) put.backgroundUrl = out.backgroundUrl;
      void vylinePutProfile(accountId, put);
      if (out.premium) void updateSessionMeta(accountId, { premium: out.premium });
    }
    return out;
  };

  // 自分の背景は getProfile に無く、home から取るまで空になる。再起動・読み直しの直後も
  // 前回の背景を返せるよう、手元（メモリ → ディスク）の背景を引き継ぐ
  const withKnownBackground = async (profile: LineProfile): Promise<LineProfile> => {
    if (profile.backgroundUrl || !profile.mid) return profile;
    let bg = mem?.profile.backgroundUrl;
    if (!bg) {
      bg = (await vylineGetProfile(accountId, profile.mid).catch(() => null))?.backgroundUrl;
    }
    // 以前の誤った URL（myhome/h/<mid>）は使わない
    if (!bg || bg.endsWith(`/${profile.mid}`)) return profile;
    return { ...profile, backgroundUrl: bg };
  };

  // 裏で新鮮な getProfile を走らせつつ、手元があれば先に返す
  const refreshInBg = () => {
    void runTalkRpcImmediate(accountId, async () => {
      try {
        const profile = await withTimeout(
          client.base.talk.getProfile(),
          MY_PROFILE_RPC_TIMEOUT_MS,
          "getProfile.bg",
        );
        const premium = await fetchPremiumStatus(accountId);
        let birthday: LineBirthday | null = mem?.profile.birthday ?? null;
        try {
          const ext = await withTimeout(
            client.base.talk.getExtendedProfile({ syncReason: "INTERNAL" }),
            2_500,
            "getExtendedProfile.bg",
          );
          const b = ext?.birthday;
          if (b) {
            birthday = formatBirthdayDisplay({
              year: b.year,
              day: b.day,
              yearEnabled: b.yearEnabled,
              dayEnabled: b.dayEnabled,
            });
          }
        } catch {
          /* optional */
        }
        const mapped = mapRaw(profile as never, birthday, premium);
        if (mapped.mid && !mapped.backgroundUrl) {
          const bg = await fetchHomeProfileBackgroundUrl(accountId, mapped.mid).catch(() => null);
          if (bg) mapped.backgroundUrl = bg;
        }
        persistAndReturn(await withKnownBackground(mapped));
      } catch (err) {
        log.debug({ accountId, err }, "fetchProfile background refresh failed");
      }
    });
  };

  if (mem && now - mem.at < MY_PROFILE_CACHE_MS * 3) {
    refreshInBg();
    return mem.profile;
  }

  if (baseProf?.mid && baseProf.displayName) {
    const quick = await withKnownBackground(
      mapRaw(baseProf, mem?.profile.birthday ?? null, mem?.profile.premium ?? null),
    );
    persistAndReturn(quick);
    refreshInBg();
    return quick;
  }

  // Vyline ディスク（自分 mid が分かっている場合）
  const knownMid = myMidCache.get(accountId) ?? baseProf?.mid;
  if (knownMid) {
    const profile = await vylineGetProfile(accountId, String(knownMid));
    if (profile?.displayName) {
      const mapped = lineProfileFromVyline(profile);
      mapped.premium =
        premiumStatusCache.get(accountId)?.premium ?? (await fetchPremiumStatus(accountId));
      setBoundedCacheEntry(myProfileCache, accountId, { at: now, profile: mapped }, 32);
      refreshInBg();
      return mapped;
    }
  }

  try {
    const profile = await withTimeout(
      client.base.talk.getProfile(),
      MY_PROFILE_RPC_TIMEOUT_MS,
      "getProfile",
    );
    const premium = await fetchPremiumStatus(accountId);
    let birthday: LineBirthday | null = null;
    try {
      const ext = await withTimeout(
        client.base.talk.getExtendedProfile({ syncReason: "INTERNAL" }),
        2_500,
        "getExtendedProfile",
      );
      const b = ext?.birthday;
      if (b) {
        birthday = formatBirthdayDisplay({
          year: b.year,
          day: b.day,
          yearEnabled: b.yearEnabled,
          dayEnabled: b.dayEnabled,
        });
      }
    } catch (err) {
      log.debug({ accountId, err }, "getExtendedProfile skipped");
    }

    const out = persistAndReturn(
      await withKnownBackground(mapRaw(profile as never, birthday, premium)),
    );
    log.debug({ accountId, mid: out.mid, hasThumb: Boolean(out.thumbnailUrl) }, "profile fetched");
    return out;
  } catch (err) {
    log.debug({ accountId, err }, "fetchProfile timed out — fallback");
    if (mem) return mem.profile;
    if (baseProf?.mid) {
      const premium = await fetchPremiumStatus(accountId).catch(() => null);
      return persistAndReturn(await withKnownBackground(mapRaw(baseProf, null, premium)));
    }
    throw err;
  }
}

type ContactV3Like = {
  targetUserMid?: string;
  targetProfileDetail?: {
    profileName?: string;
    pictureStatus?: string;
    profileId?: string;
    statusMessage?: { text?: string };
  };
  friendDetail?: { user?: { overriddenName?: string } };
  userType?: number;
};

function buildProfileDetail(input: {
  profileName?: string;
  pictureStatus?: string;
  profileId?: string;
  statusMessage?: string | { text?: string } | null;
}): NonNullable<ContactV3Like["targetProfileDetail"]> {
  const detail: NonNullable<ContactV3Like["targetProfileDetail"]> = {
    profileName: input.profileName ?? "",
    pictureStatus: input.pictureStatus ?? "",
    profileId: input.profileId ?? "",
  };
  if (typeof input.statusMessage === "string" && input.statusMessage) {
    detail.statusMessage = { text: input.statusMessage };
  } else if (
    input.statusMessage &&
    typeof input.statusMessage === "object" &&
    input.statusMessage.text
  ) {
    detail.statusMessage = { text: input.statusMessage.text };
  }
  return detail;
}

function statusMessageText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "text" in value) {
    return String((value as { text?: string }).text ?? "");
  }
  return "";
}

/** userType（Thrift enum は "BOT"/"USER" 文字列 or 数値 2/1）→ 数値 */
export function userTypeToNum(value: unknown): number | null {
  if (value === "BOT" || value === 2) return 2;
  if (value === "USER" || value === 1) return 1;
  return null;
}

function mapContactV3Like(raw: ContactV3Like, fallbackMid: string): LineProfile {
  const pd = raw.targetProfileDetail ?? {};
  const overriddenName = raw.friendDetail?.user?.overriddenName;
  const displayName = String(overriddenName || pd.profileName || fallbackMid);
  const thumbnailUrl = pictureStatusToUrl(pd.pictureStatus) ?? "";
  const out: LineProfile = {
    mid: String(raw.targetUserMid ?? fallbackMid),
    displayName,
    thumbnailUrl,
    pictureStatus: String(pd.pictureStatus ?? ""),
    statusMessage: statusMessageText(pd.statusMessage),
    userid: "",
    profileId: String(pd.profileId ?? ""),
    phoneticName: "",
    picturePath: "",
    musicProfile: "",
    videoProfile: "",
  };
  // 公式アカウント判定: userType=BOT(2)（Thrift は文字列 enum で返る）
  const ut = userTypeToNum((raw as { userType?: unknown }).userType);
  if (ut != null) out.userType = ut;
  return out;
}

function lineProfileFromVyline(c: {
  mid: string;
  displayName: string;
  phoneticName?: string;
  thumbnailUrl?: string;
  statusMessage?: string;
  musicProfile?: string;
  birthday?: string;
  backgroundUrl?: string;
}): LineProfile {
  const profile: LineProfile = {
    mid: c.mid,
    userid: "",
    displayName: c.displayName,
    phoneticName: c.phoneticName ?? "",
    pictureStatus: "",
    thumbnailUrl: c.thumbnailUrl ?? "",
    statusMessage: c.statusMessage ?? "",
    picturePath: "",
    musicProfile: c.musicProfile ?? "",
    videoProfile: "",
    profileId: "",
    birthday: c.birthday ? { display: c.birthday, day: "" } : null,
  };
  if (c.backgroundUrl) profile.backgroundUrl = c.backgroundUrl;
  return profile;
}

/** getContactsV3 をバッチで叩いて VylineCache に載せる（小チャンク・長め timeout・失敗時は stale 許可） */
export async function fetchContactsBatch(
  accountId: string,
  mids: string[],
): Promise<Map<string, LineProfile>> {
  // Refresh token before making contact requests to ensure it's valid
  await AuthService.tryRefreshToken(accountId);

  const unique = [...new Set(mids.filter((m) => m.startsWith("u")))];
  const out = new Map<string, LineProfile>();
  if (unique.length === 0) return out;

  const cached = await vylineGetProfiles(accountId, unique);
  const needRpc: string[] = [];
  for (const mid of unique) {
    const c = cached.get(mid);
    if (c && !vylineProfileNeedsRefresh(c)) {
      out.set(mid, lineProfileFromVyline(c));
    } else if (c) {
      // stale でも名前があるなら先に載せる（RPC 失敗時のフォールバック）
      out.set(mid, lineProfileFromVyline(c));
      needRpc.push(mid);
    } else {
      needRpc.push(mid);
    }
  }

  if (needRpc.length === 0) return out;

  const client = requireClient(accountId);
  const CHUNK = Math.max(4, Math.min(CONTACT_BATCH_CHUNK, 20));
  const toPut: Array<{
    mid: string;
    displayName: string;
    thumbnailUrl?: string;
    statusMessage?: string;
  }> = [];

  for (let i = 0; i < needRpc.length; i += CHUNK) {
    const chunk = needRpc.slice(i, i + CHUNK);
    let chunkOk = false;
    try {
      const res = await withTimeout(
        client.base.relation.getContactsV3({ mids: chunk }),
        CONTACT_RPC_TIMEOUT_MS,
        "getContactsV3.batch",
      );
      for (const raw of res.responses ?? []) {
        const mapped = mapContactV3Like(
          raw as ContactV3Like,
          String((raw as ContactV3Like).targetUserMid ?? ""),
        );
        if (!mapped.mid) continue;
        out.set(mapped.mid, mapped);
        chunkOk = true;
        const put: {
          mid: string;
          displayName: string;
          thumbnailUrl?: string;
          statusMessage?: string;
        } = { mid: mapped.mid, displayName: mapped.displayName };
        if (mapped.thumbnailUrl) put.thumbnailUrl = mapped.thumbnailUrl;
        if (mapped.statusMessage) put.statusMessage = mapped.statusMessage;
        toPut.push(put);
        setBoundedCacheEntry(
          contactProfileCache,
          `${accountId}:${mapped.mid}`,
          {
            at: Date.now(),
            profile: mapped,
          },
          1_024,
        );
      }
    } catch (err) {
      log.debug(
        {
          accountId,
          chunk: chunk.length,
          err: err instanceof Error ? err.message : String(err),
        },
        "fetchContactsBatch chunk failed — trying individual",
      );
    }

    // チャンク失敗時は個人取得でフォールバック
    if (!chunkOk) {
      for (const mid of chunk) {
        // キャッシュから既に取得済みならスキップ
        if (out.has(mid)) continue;
        try {
          const raw = await withTimeout(
            client.base.relation.getContactsV3({ mids: [mid] }),
            CONTACT_INDIVIDUAL_TIMEOUT_MS,
            "getContactsV3.individual",
          );
          const first = raw.responses?.[0] as ContactV3Like | undefined;
          if (first?.targetUserMid) {
            const mapped = mapContactV3Like(first, String(first.targetUserMid));
            if (mapped.mid) {
              out.set(mapped.mid, mapped);
              const put: {
                mid: string;
                displayName: string;
                thumbnailUrl?: string;
                statusMessage?: string;
              } = { mid: mapped.mid, displayName: mapped.displayName };
              if (mapped.thumbnailUrl) put.thumbnailUrl = mapped.thumbnailUrl;
              if (mapped.statusMessage) put.statusMessage = mapped.statusMessage;
              toPut.push(put);
              setBoundedCacheEntry(
                contactProfileCache,
                `${accountId}:${mapped.mid}`,
                {
                  at: Date.now(),
                  profile: mapped,
                },
                1_024,
              );
            }
          }
        } catch {
          /* individual also failed — leave as MID */
        }
      }
    }
  }

  // getContactsV3 は有効メンバーでも 0 応答で落とすことがある（Desktop 差分）
  // → getContactsV2 / getTargetProfiles / getContact の連鎖で解決する
  const stillMissing = needRpc.filter((mid) => {
    const p = out.get(mid);
    return !p || !p.displayName || /^[ucr][0-9a-f]{32}$/i.test(p.displayName);
  });
  for (const mid of stillMissing) {
    try {
      const raw = await withTimeout(
        resolveUserContactV3Like(client, mid, { skipV3: true }),
        CONTACT_INDIVIDUAL_TIMEOUT_MS,
        "contactsFallback",
      );
      if (!raw?.targetUserMid) continue;
      const mapped = mapContactV3Like(raw, mid);
      if (!mapped.mid || !mapped.displayName) continue;
      out.set(mapped.mid, mapped);
      const put: {
        mid: string;
        displayName: string;
        thumbnailUrl?: string;
        statusMessage?: string;
      } = { mid: mapped.mid, displayName: mapped.displayName };
      if (mapped.thumbnailUrl) put.thumbnailUrl = mapped.thumbnailUrl;
      if (mapped.statusMessage) put.statusMessage = mapped.statusMessage;
      toPut.push(put);
      setBoundedCacheEntry(
        contactProfileCache,
        `${accountId}:${mapped.mid}`,
        {
          at: Date.now(),
          profile: mapped,
        },
        1_024,
      );
    } catch {
      /* fallback also failed — leave as MID */
    }
  }

  if (toPut.length) void vylinePutProfiles(accountId, toPut);
  return out;
}

/** 起動用: VylineCache 全体 */
export async function loadVylineProfileCache(accountId: string) {
  const db = await vylineLoadCache(accountId);
  return { profiles: db.profiles, groups: db.groups };
}

/**
 * グループメンバー一覧（VylineCache + getChats(withMembers) + バッチプロフィール）
 */
export async function fetchChatMembersDetailed(
  accountId: string,
  chatMid: string,
): Promise<{
  chatMid: string;
  name: string;
  thumbnailUrl?: string;
  members: Array<{
    mid: string;
    displayName: string;
    thumbnailUrl?: string;
    statusMessage?: string;
  }>;
  fromCache?: boolean;
}> {
  // Refresh token before making member list request
  await AuthService.tryRefreshToken(accountId);

  const cached = await vylineGetGroup(accountId, chatMid);
  if (cached && !vylineGroupNeedsRefresh(cached) && cached.members.length > 0) {
    const members = cached.members.map((m) => {
      const row: { mid: string; displayName: string; thumbnailUrl?: string } = {
        mid: m.mid,
        displayName: m.displayName,
      };
      if (m.thumbnailUrl) row.thumbnailUrl = m.thumbnailUrl;
      return row;
    });
    const out: {
      chatMid: string;
      name: string;
      thumbnailUrl?: string;
      members: typeof members;
      fromCache: true;
    } = { chatMid, name: cached.name, members, fromCache: true };
    if (cached.thumbnailUrl) out.thumbnailUrl = cached.thumbnailUrl;
    return out;
  }

  const memberMids = await fetchChatMemberMids(accountId, chatMid);

  // メンバーが取得できずキャッシュにデータがある場合はキャッシュを使う
  if (memberMids.length === 0 && cached?.members.length) {
    const cachedMembers = cached.members.map((m) => {
      const row: { mid: string; displayName: string; thumbnailUrl?: string } = {
        mid: m.mid,
        displayName: m.displayName,
      };
      if (m.thumbnailUrl) row.thumbnailUrl = m.thumbnailUrl;
      return row;
    });
    const out = { chatMid, name: cached.name, members: cachedMembers, fromCache: true };
    if (cached.thumbnailUrl) (out as { thumbnailUrl?: string }).thumbnailUrl = cached.thumbnailUrl;
    return out;
  }

  let name = cached?.name ?? chatMid;
  let thumbnailUrl = cached?.thumbnailUrl;
  try {
    const groupProf = await fetchContactProfile(accountId, chatMid);
    if (groupProf) {
      name = groupProf.displayName || name;
      thumbnailUrl = groupProf.thumbnailUrl || thumbnailUrl;
    }
  } catch {
    /* skip */
  }

  const profiles = await fetchContactsBatch(accountId, memberMids);
  const members = memberMids.map((mid) => {
    const p = profiles.get(mid);
    const row: {
      mid: string;
      displayName: string;
      thumbnailUrl?: string;
      statusMessage?: string;
    } = {
      mid,
      displayName:
        p?.displayName && !/^[ucr][0-9a-f]{32}$/i.test(p.displayName) ? p.displayName : mid,
    };
    if (p?.thumbnailUrl) row.thumbnailUrl = p.thumbnailUrl;
    if (p?.statusMessage) row.statusMessage = p.statusMessage;
    return row;
  });

  const groupPut: {
    chatMid: string;
    name: string;
    thumbnailUrl?: string;
    memberMids: string[];
    members: Array<{ mid: string; displayName: string; thumbnailUrl?: string }>;
  } = {
    chatMid,
    name,
    memberMids,
    members: members.map((m) => {
      const row: { mid: string; displayName: string; thumbnailUrl?: string } = {
        mid: m.mid,
        displayName: m.displayName,
      };
      if (m.thumbnailUrl) row.thumbnailUrl = m.thumbnailUrl;
      return row;
    }),
  };
  if (thumbnailUrl) groupPut.thumbnailUrl = thumbnailUrl;

  // メンバー名がすべてMIDのままならキャッシュを汚染しない（要再試行）
  const resolvedCount = members.filter((m) => !/^[ucr][0-9a-f]{32}$/i.test(m.displayName)).length;
  const allUnresolved = memberMids.length > 0 && resolvedCount === 0;
  if (!allUnresolved) {
    void vylinePutGroup(accountId, groupPut);
  } else {
    log.debug(
      { accountId, chatMid, memberMids: memberMids.length },
      "fetchChatMembersDetailed: all profiles unresolved — skip cache write",
    );
  }

  const result: {
    chatMid: string;
    name: string;
    thumbnailUrl?: string;
    members: typeof members;
  } = { chatMid, name, members };
  if (thumbnailUrl) result.thumbnailUrl = thumbnailUrl;
  return result;
}

type CommonGroupInfo = {
  chatMid: string;
  name: string;
  thumbnailUrl?: string;
  memberMids: string[];
};

/**
 * 指定ユーザーと共通のグループを VylineCache（groups DB）から一括読みで返す。
 * メモリ DB の一括走査なので RPC なしで即返る（未読込グループも対象）。
 */
export async function getCommonGroupsForUser(
  accountId: string,
  targetMid: string,
  opts?: { excludeChatMid?: string },
): Promise<CommonGroupInfo[]> {
  const db = await vylineLoadCache(accountId);
  const hits: CommonGroupInfo[] = [];
  for (const group of Object.values(db.groups)) {
    if (!group || !Array.isArray(group.memberMids)) continue;
    if (!group.memberMids.includes(targetMid)) continue;
    if (opts?.excludeChatMid && group.chatMid === opts.excludeChatMid) continue;
    if (group.memberMids.length === 0) continue;
    const info: CommonGroupInfo = {
      chatMid: group.chatMid,
      name: group.name || group.chatMid,
      memberMids: group.memberMids,
    };
    if (group.thumbnailUrl) info.thumbnailUrl = group.thumbnailUrl;
    hits.push(info);
  }
  // 直近の参加順（name 昇順・安定）に並べる
  hits.sort((a, b) => a.name.localeCompare(b.name, "ja"));
  return hits;
}

/** 友達以外（グループメンバー等）も含め u* プロフィールを段階的に解決 */
async function resolveUserContactV3Like(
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
  const now = Date.now();

  const cached = contactProfileCache.get(cacheKey);
  if (cached && now - cached.at < CONTACT_PROFILE_CACHE_MS) {
    if (targetMid.startsWith("u") && !cached.profile.backgroundUrl) {
      const next = { ...cached.profile };
      try {
        const bg = await fetchHomeProfileBackgroundUrl(accountId, targetMid);
        if (bg) {
          next.backgroundUrl = bg;
          setBoundedCacheEntry(
            contactProfileCache,
            cacheKey,
            { at: Date.now(), profile: next },
            1_024,
          );
          return next;
        }
      } catch {
        /* optional */
      }
    }
    return cached.profile;
  }

  // 直近で解決失敗した相手は短時間スキップ（同じ遅い RPC チェーンを繰り返さない）
  const missAt = contactProfileMiss.get(cacheKey);
  if (missAt != null && now - missAt < CONTACT_PROFILE_MISS_MS) {
    return cached?.profile ?? null;
  }

  // 同一 MID への並行呼び出しは 1 本の in-flight にまとめる（フロントの複数経路が同時に叩いても 1 回の RPC）
  const inflight = contactProfileInflight.get(cacheKey);
  if (inflight) return inflight;

  const task = (async (): Promise<LineProfile | null> => {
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
      setBoundedCacheEntry(contactProfileCache, cacheKey, { at: Date.now(), profile }, 1_024);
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
        setBoundedCacheEntry(contactProfileCache, cacheKey, { at: Date.now(), profile }, 1_024);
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
      setBoundedCacheEntry(contactProfileMiss, cacheKey, Date.now(), 1_024);
      return cached?.profile ?? null;
    } catch (err) {
      log.debug(
        { accountId, targetMid, err: err instanceof Error ? err.message : String(err) },
        "fetchContactProfile timed out — using cache if any",
      );
      setBoundedCacheEntry(contactProfileMiss, cacheKey, Date.now(), 1_024);
      if (vylineHit) {
        return lineProfileFromVyline(vylineHit);
      }
      return cached?.profile ?? null;
    }
  })();

  contactProfileInflight.set(cacheKey, task);
  const cleanup = () => {
    contactProfileInflight.delete(cacheKey);
  };
  task.then(cleanup, cleanup);
  return task;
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
export async function fetchChatMemberMids(accountId: string, chatMid: string): Promise<string[]> {
  if (!chatMid.startsWith("c") && !chatMid.startsWith("r")) return [];
  const client = requireClient(accountId);
  try {
    // Desktop 準拠: getChat 単体ではなく getChats 一覧 API でメンバー付き取得
    const res = await withTimeout(
      client.base.talk.getChats({
        chatMids: [chatMid],
        withMembers: true,
        withInvitees: true,
      }),
      READ_MEMBERS_TIMEOUT_MS,
      "getChats.members",
    );
    const chat = (res as { chats?: unknown[] })?.chats?.[0] as
      | {
          extra?: {
            groupExtra?: { memberMids?: unknown };
            peerExtra?: unknown;
          };
        }
      | undefined;
    if (!chat) return [];

    const mids = chat.extra?.groupExtra?.memberMids;
    if (Array.isArray(mids)) return mids.map(String).filter((m) => m.startsWith("u"));
    if (mids && typeof mids === "object") {
      // GroupExtra.memberMids: Record<mid, joinedAt>
      return Object.keys(mids as Record<string, unknown>).filter((k) => k.startsWith("u"));
    }
    return [];
  } catch (err) {
    log.debug({ accountId, chatMid, err }, "fetchChatMemberMids failed");
    return [];
  }
}

// ─── Profile / Chat admin / Contacts (domain facade) ───────────────────────
// Desktop: TalkService_updateProfileAttributes / updateChat / updateContactSetting

/** 自分プロフィール属性更新（表示名・ステメ等） */
export async function updateMyProfile(
  accountId: string,
  input: ProfileUpdateInput,
): Promise<LineProfile> {
  const client = requireClient(accountId);
  const session = wrapSession(client);

  // musicProfile は ANDROIDSECONDARY 等で "music profile update not allowed"
  // → 書き込みは行わずログのみ（取得・表示は fetchProfile 側）
  const { musicProfile, ...attrs } = input;
  if (musicProfile !== undefined) {
    log.info({ accountId }, "musicProfile write skipped (server rejects on this device type)");
  }

  const attrInput: ProfileUpdateInput = { ...attrs };
  if (Object.keys(attrInput).length > 0) {
    await session.profile.update(attrInput);
  }

  myMidCache.delete(accountId);
  myProfileCache.delete(accountId);
  log.info({ accountId, keys: Object.keys(input) }, "my profile updated");

  // getProfile がキュー渋滞で固まるのを避ける
  try {
    return await withTimeout(fetchProfile(accountId), 6_000, "fetchProfile.afterUpdate");
  } catch {
    return {
      mid: "",
      userid: "",
      displayName: input.displayName ?? "",
      phoneticName: input.phoneticName ?? "",
      pictureStatus: "",
      thumbnailUrl: "",
      statusMessage: input.statusMessage ?? "",
      picturePath: "",
      musicProfile: musicProfile ?? "",
      videoProfile: "",
      profileId: "",
    };
  }
}

/** 自分のアバター画像を OBS アップロード + ProfileAttribute.PICTURE 更新 */
export async function updateMyProfileImage(
  accountId: string,
  bytes: Uint8Array,
  mime = "image/jpeg",
): Promise<{ objId: string; objHash: string; profile: LineProfile }> {
  const client = requireClient(accountId);
  const session = wrapSession(client);
  const blob = new Blob([Uint8Array.from(bytes)], { type: mime });
  const uploaded = await session.profile.uploadAvatar(blob);
  myMidCache.delete(accountId);
  const profile = await fetchProfile(accountId);
  log.info({ accountId, objId: uploaded.objId }, "my profile image updated");
  return { ...uploaded, profile };
}

/** 自分のプロフィール背景 */
export async function updateMyProfileBackground(
  accountId: string,
  bytes: Uint8Array,
  mime = "image/jpeg",
): Promise<{ objId: string; objHash: string; backgroundUrl: string }> {
  const client = requireClient(accountId);
  const session = wrapSession(client);
  const blob = new Blob([Uint8Array.from(bytes)], { type: mime });
  const uploaded = await session.profile.uploadBackground(blob);
  log.info({ accountId, objId: uploaded.objId }, "my profile background updated");
  const backgroundUrl = backgroundObjToUrl(uploaded.objId) ?? "";
  // プロフィールキャッシュにも反映（起動直後に取れるように）
  const mid = client.base.profile?.mid;
  if (mid) {
    const mem = myProfileCache.get(accountId);
    const profile = mem?.profile;
    if (profile) {
      const next = { ...profile, backgroundUrl };
      setBoundedCacheEntry(myProfileCache, accountId, { at: Date.now(), profile: next }, 32);
      void vylinePutProfile(accountId, {
        mid,
        displayName: profile.displayName,
        statusMessage: profile.statusMessage,
        musicProfile: profile.musicProfile,
        phoneticName: profile.phoneticName,
        backgroundUrl,
      }).catch(() => undefined);
    }
  }
  return { ...uploaded, backgroundUrl };
}

/** 友だち表示名 override（null で解除） */
export async function renameContact(accountId: string, input: ContactRenameInput): Promise<void> {
  await assertChatUnlocked(accountId, input.mid);
  const client = requireClient(accountId);
  await wrapSession(client).contacts.rename(input);
  log.info({ accountId, mid: input.mid }, "contact renamed");
  void vylinePutProfile(accountId, {
    mid: input.mid,
    displayName: input.displayNameOverride ?? input.mid,
  });
}

/** 友だちを削除 — LINE: updateContactSetting(CONTACT_SETTING_DELETE) */
export async function deleteContactMid(accountId: string, mid: string): Promise<void> {
  if (!/^u[0-9a-f]{32}$/i.test(mid)) throw new Error("user MID required");
  if (mid.toLowerCase() === "u085311ecd9e3e3d74ae4c9f5437cbcb5") {
    throw new ProtectedContactDeleteError();
  }
  const client = requireClient(accountId);
  await wrapSession(client).contacts.delete(mid);
  invalidateMessageBoxesCache(accountId);
  chatsCache.delete(accountId);
  log.info({ accountId, mid }, "contact deleted from friend list");
}

/** ログアウト/アカウント切替時にこのモジュールの揮発キャッシュを解放する。 */
export function clearContactCachesForAccount(accountId: string): void {
  deleteAccountPrefixed(homeBackgroundCache, accountId);
  deleteAccountPrefixed(contactProfileCache, accountId);
  deleteAccountPrefixed(contactProfileInflight, accountId);
  deleteAccountPrefixed(contactProfileMiss, accountId);
  deleteAccountPrefixed(groupProfileMiss, accountId);
  myProfileCache.delete(accountId);
  premiumStatusCache.delete(accountId);
}
