/**
 * lineService/contacts/myProfile.ts — プロフィール・連絡先: 自分プロフィール・Premium 判定。
 *
 * lineService/contacts.ts から挙動を変えずに切り出したもの。
 */

import type { LineProfile, LineBirthday } from "@vyline/types";
import { AuthService } from "../../../auth/mod.js";
import { LINEStruct } from "@vyline-dev/protocol/stack/thrift";
import { runTalkRpcImmediate } from "../../../line/clientManager.js";
import { vylineGetProfile, vylinePutProfile } from "../../../storage/vylineCache.js";
import { updateSessionMeta } from "../../../storage/tokenStore.js";
import { log, myMidCache, requireClient, withTimeout } from "../runtime.js";
import {
  extractBackgroundUrl,
  fetchHomeProfileBackgroundUrl,
  formatBirthdayDisplay,
  lineProfileFromVyline,
  pictureStatusToUrl,
} from "./shared.js";
import {
  MY_PROFILE_CACHE_MS,
  MY_PROFILE_RPC_TIMEOUT_MS,
  myProfileCache,
  premiumStatusCache,
} from "./cache.js";
import type { PremiumStatus } from "./cache.js";

export async function fetchPremiumStatus(accountId: string): Promise<PremiumStatus> {
  const cached = premiumStatusCache.get(accountId);
  if (cached) {
    return cached;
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

  premiumStatusCache.set(accountId, premium);
  void updateSessionMeta(accountId, { premium });
  return premium;
}

/** 自分のプロフィール取得（メモリ / base.profile / Vyline 優先、RPC は短タイムアウト） */
export async function fetchProfile(accountId: string): Promise<LineProfile> {
  // Refresh token before making profile requests to ensure it's valid
  await AuthService.tryRefreshToken(accountId);

  const now = Date.now();
  const mem = myProfileCache.entry(accountId);
  if (mem && now - mem.at < MY_PROFILE_CACHE_MS) {
    if (mem.value.premium) return mem.value;
    const premium = premiumStatusCache.get(accountId) ?? (await fetchPremiumStatus(accountId));
    const next = { ...mem.value, premium };
    myProfileCache.set(accountId, next, { at: mem.at });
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
      myMidCache.set(accountId, out.mid);
      myProfileCache.set(accountId, out);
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
    let bg = mem?.value.backgroundUrl;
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
        let birthday: LineBirthday | null = mem?.value.birthday ?? null;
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
    return mem.value;
  }

  if (baseProf?.mid && baseProf.displayName) {
    const quick = await withKnownBackground(
      mapRaw(baseProf, mem?.value.birthday ?? null, mem?.value.premium ?? null),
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
      mapped.premium = premiumStatusCache.get(accountId) ?? (await fetchPremiumStatus(accountId));
      myProfileCache.set(accountId, mapped, { at: now });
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
    if (mem) return mem.value;
    if (baseProf?.mid) {
      const premium = await fetchPremiumStatus(accountId).catch(() => null);
      return persistAndReturn(await withKnownBackground(mapRaw(baseProf, null, premium)));
    }
    throw err;
  }
}
