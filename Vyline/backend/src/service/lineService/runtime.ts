/**
 * lineService/runtime.ts — 共通基盤。
 * クライアント取得・タイムアウト・bounded cache・共通エラー。
 * ドメインを持たない最小の leaf モジュール。
 */

import { childLogger } from "../../logger.js";
import { getClient } from "../../line/clientManager.js";
import { isChatLocked } from "../../storage/chatLockStore.js";

export class ChatLockedError extends Error {
  readonly code = "CHAT_LOCKED";

  constructor() {
    super("このチャットはロック中のため操作できません");
    this.name = "ChatLockedError";
  }
}

export async function assertChatUnlocked(accountId: string, chatMid: string): Promise<void> {
  if (await isChatLocked(accountId, chatMid)) throw new ChatLockedError();
}

export const log = childLogger("service:line");

export const myMidCache = new Map<string, string>();

export const READ_RANGE_TIMEOUT_MS = Number(process.env.VYLINE_READ_RANGE_TIMEOUT_MS ?? 10_000);

export const READ_MEMBERS_TIMEOUT_MS = Number(process.env.VYLINE_READ_MEMBERS_TIMEOUT_MS ?? 8_000);

/** ECONNRESET などの一時的エラーで最大2回リトライ */
export async function withRetryOnReset<T>(fn: () => Promise<T>, label: string): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isReset = msg.includes("ECONNRESET") || msg.includes("socket connection was closed");
      if (isReset && attempt < 1) {
        log.debug({ label, attempt }, "retrying on connection reset");
        await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  throw new Error("unreachable");
}

export const MAX_EPHEMERAL_CACHE_ENTRIES = 2_048;

export function setBoundedCacheEntry<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxSize: number,
): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

export function deleteAccountPrefixed(
  cache: { keys(): IterableIterator<string>; delete(key: string): unknown },
  accountId: string,
): void {
  const prefix = `${accountId}:`;
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}

export function isTimeoutError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("timed out") ||
    msg.includes("TimeoutError") ||
    (err instanceof Error && err.name === "TimeoutError")
  );
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timeoutId);
        resolve(value);
      },
      (error) => {
        clearTimeout(timeoutId);
        reject(error);
      },
    );
  });
}

export async function resolveMyMid(
  client: NonNullable<ReturnType<typeof getClient>>,
  accountId: string,
): Promise<string> {
  const cached = myMidCache.get(accountId);
  if (cached) return cached;
  const fromBase = client.base.profile?.mid;
  if (fromBase) {
    const mid = String(fromBase);
    setBoundedCacheEntry(myMidCache, accountId, mid, 32);
    return mid;
  }
  const profile = await withTimeout(
    client.base.talk.getProfile(),
    READ_RANGE_TIMEOUT_MS,
    "getProfile",
  );
  const mid = String(profile.mid);
  setBoundedCacheEntry(myMidCache, accountId, mid, 32);
  return mid;
}

// ─── public API ───────────────────────────────

export class NotLoggedInError extends Error {
  constructor(accountId: string) {
    super(`not logged in: ${accountId}`);
    this.name = "NotLoggedInError";
  }
}

export function requireClient(accountId: string) {
  const client = getClient(accountId);
  if (!client) throw new NotLoggedInError(accountId);
  return client;
}

/** ログアウト/アカウント切替時にこのモジュールの揮発キャッシュを解放する。 */
export function clearRuntimeAccountCaches(accountId: string): void {
  myMidCache.delete(accountId);
}
