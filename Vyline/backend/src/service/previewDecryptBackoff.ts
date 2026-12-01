import type { TtlCache } from "./lineService/cache.js";

/** プレビュー復号失敗の再試行間隔 */
export const PREVIEW_DECRYPT_RETRY_DELAY_MS = 5 * 60_000;

/** 記録する失敗エントリの上限 */
export const MAX_PREVIEW_DECRYPT_FAILURES = 500;

export function shouldSkipPreviewDecrypt(
  failures: TtlCache<true>,
  key: string,
  now = Date.now(),
): boolean {
  return failures.has(key, now);
}

export function recordPreviewDecryptFailure(failures: TtlCache<true>, key: string): void {
  failures.set(key, true);
}
