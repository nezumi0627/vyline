/**
 * lineService/contacts/shared.ts — プロフィール・連絡先: プロフィール画像・背景・誕生日・マッピングの純粋ヘルパー。
 *
 * lineService/contacts.ts から挙動を変えずに切り出したもの。
 */

import type { LineProfile, LineBirthday } from "@vyline/types";
import { log, requireClient, withTimeout } from "../runtime.js";
import { TtlCache } from "../cache.js";

export function pictureStatusToUrl(s: string | undefined | null): string | null {
  if (!s || s.trim() === "") return null;
  if (s.startsWith("https://") || s.startsWith("http://")) return s;
  const cleaned = s.startsWith("/") ? s.slice(1) : s;
  return `https://profile.line-scdn.net/${cleaned}`;
}

/** プロフィール背景（OBS myhome / cover） */
export function backgroundObjToUrl(objId: string | undefined | null): string | null {
  if (!objId || !String(objId).trim()) return null;
  const s = String(objId).trim();
  if (s.startsWith("https://") || s.startsWith("http://")) return s;
  return `https://obs.line-apps.com/r/myhome/h/${s}`;
}

// ─── プロフィール背景（他ユーザー）────────────────

/** home/profile から背景 URL を抽出するキー候補 */
export const HOME_BACKGROUND_KEYS = [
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

const LINE_CDN_HOSTS = new Set([
  "obs.line-scdn.net",
  "obs.line-apps.com",
  "profile.line-scdn.net",
  "static.line-scdn.net",
]);

/** URL のホスト名が LINE CDN と完全一致するかどうか（部分文字列判定はしない）。 */
function isLineCdnUrl(s: string): boolean {
  try {
    return LINE_CDN_HOSTS.has(new URL(s).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** home/profile レスポンス内を再帰走査して背景画像 URL を探す（防御的） */
export function extractBackgroundUrl(value: unknown, depth = 0): string | null {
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
        isLineCdnUrl(s) ||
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

export const HOME_BACKGROUND_CACHE_MS = 30 * 60 * 1000; // 30 分

/** カバー画像 URL（空文字は「未設定」の negative cache） */
export const homeBackgroundCache = new TtlCache<string>({
  ttlMs: HOME_BACKGROUND_CACHE_MS,
  maxSize: 512,
});

export const HOME_BACKGROUND_RPC_TIMEOUT_MS = 6_000;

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
export async function fetchHomeProfileBackgroundUrl(
  accountId: string,
  targetMid: string,
): Promise<string | null> {
  if (!targetMid.startsWith("u")) return null;
  const key = `${accountId}:${targetMid}`;
  const cached = homeBackgroundCache.get(key);
  if (cached !== undefined) {
    return cached || null;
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
      homeBackgroundCache.set(key, url);
      return url;
    }
    homeBackgroundCache.set(key, "");
    return null;
  } catch (err) {
    log.debug({ accountId, targetMid, err }, "home cover background fetch failed");
    homeBackgroundCache.set(key, "");
    return null;
  }
}

export function formatBirthdayDisplay(b: {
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

export type ContactV3Like = {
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

export function buildProfileDetail(input: {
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

export function statusMessageText(value: unknown): string {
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

export function mapContactV3Like(raw: ContactV3Like, fallbackMid: string): LineProfile {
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

export function lineProfileFromVyline(c: {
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
