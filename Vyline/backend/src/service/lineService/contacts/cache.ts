/**
 * lineService/contacts/cache.ts — プロフィール・連絡先: プロフィールキャッシュ・並行抑制・定数（全モジュール共用）。
 *
 * lineService/contacts.ts から挙動を変えずに切り出したもの。
 */

import type { LineProfile } from "@vyline/types";
import { InflightCache, KeyedSet, TtlCache } from "../cache.js";

export const CONTACT_PROFILE_CACHE_MS = Number(process.env.VYLINE_CONTACT_CACHE_MS ?? 300_000);

/** getContactsV3 は混雑時に遅い。短すぎるとチャンク全滅 → 個人取得の嵐になる */
export const CONTACT_RPC_TIMEOUT_MS = Number(process.env.VYLINE_CONTACT_RPC_TIMEOUT_MS ?? 8_000);

export const CONTACT_BATCH_CHUNK = Number(process.env.VYLINE_CONTACT_BATCH_CHUNK ?? 4);

/** チャンク/個別/フォールバック RPC の並列度。逐次だとキャッシュが冷えた初回ブートストラップで数十秒待つ */
export const contactBatchConcurrencyRaw = Number(process.env.VYLINE_CONTACT_BATCH_CONCURRENCY ?? 4);
// 非数値（"auto" など）が指定されると NaN になりワーカーが 0 人になるので既定へフォールバック
export const CONTACT_BATCH_CONCURRENCY = Number.isFinite(contactBatchConcurrencyRaw)
  ? contactBatchConcurrencyRaw
  : 4;

export const CONTACT_INDIVIDUAL_TIMEOUT_MS = Number(
  process.env.VYLINE_CONTACT_INDIVIDUAL_TIMEOUT_MS ?? 2_500,
);

export const MY_PROFILE_CACHE_MS = Number(process.env.VYLINE_MY_PROFILE_CACHE_MS ?? 120_000);

export const MY_PROFILE_RPC_TIMEOUT_MS = Number(
  process.env.VYLINE_MY_PROFILE_RPC_TIMEOUT_MS ?? 10_000,
);

/** 解決失敗 MID を短時間スキップ（公式アカウント等で毎回 getContactsV3→V2→getTargetProfiles の遅い連鎖を繰り返さない） */
export const CONTACT_PROFILE_MISS_MS = Number(process.env.VYLINE_CONTACT_MISS_CACHE_MS ?? 60_000);

export const PREMIUM_STATUS_CACHE_MS = Number(
  process.env.VYLINE_PREMIUM_STATUS_CACHE_MS ?? 10 * 60_000,
);

/** getChat が失敗したグループ（退出済み等）— セッション中は再試行しない */
export const groupProfileMiss = new KeyedSet();

export const contactProfileCache = new TtlCache<LineProfile>({
  ttlMs: CONTACT_PROFILE_CACHE_MS,
  maxSize: 1_024,
});

/** 同一 MID への並行 contact RPC を 1 本にまとめる（フロント複数経路が同時に叩いても RPC チェーンは 1 回） */
export const contactProfileInflight = new InflightCache<LineProfile | null>();

export const contactProfileMiss = new TtlCache<true>({
  ttlMs: CONTACT_PROFILE_MISS_MS,
  maxSize: 1_024,
});

export const myProfileCache = new TtlCache<LineProfile>({
  ttlMs: MY_PROFILE_CACHE_MS,
  maxSize: 32,
});

export type PremiumStatus = {
  active: boolean;
  planType?: string | number;
  validUntil?: number;
  onFreeTrial?: boolean;
  willExpire?: boolean;
};

export const premiumStatusCache = new TtlCache<PremiumStatus>({
  ttlMs: PREMIUM_STATUS_CACHE_MS,
  maxSize: 32,
});

export class ProtectedContactDeleteError extends Error {
  readonly code = "PROTECTED_CONTACT_DELETE";

  constructor() {
    super("この友だちは保護対象のため削除できません");
    this.name = "ProtectedContactDeleteError";
  }
}
