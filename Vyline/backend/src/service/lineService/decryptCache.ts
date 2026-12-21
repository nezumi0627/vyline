/**
 * lineService/decryptCache.ts — #520 復号結果キャッシュ（leaf モジュール）。
 *
 * 復号できたメッセージの結果を、メッセージ ID と暗号文 (chunks) の組で覚えておく。
 * 同じ暗号文は同じ平文になるため、同じ履歴を取得し直しても鍵の準備と復号をしない。
 * 既読数やリアクションは復号で変わらないため、取得し直した raw の値をそのまま使う。
 *
 * 露出の上限:
 * - TTL 10 分 (M8)。復号済み平文がプロセス存続中ずっと残らないよう、有効期限を付ける。
 *   ヒット時に再 set しない (L10) ため、TTL は初回復号からの固定の上限になる。
 * - 上限 4,096 件 (LRU)。TTL とは別に件数でも縛る。
 * - アカウント単位の解放は cache.ts の registry 経由 (clearRegisteredAccountCaches)。
 *   鍵のクリア時は clearDecryptedMessageCache() でチャット単位に消す (M9)。
 *
 * 鍵識別子 (L9): キーは chunks 全体 (送信者鍵 ID = chunks[3]、受信者／グループ鍵 ID =
 * chunks[4] を含む) と contentType・contentMetadata のハッシュから作るため、
 * 鍵が変わって暗号文が変わればヒットしない。鍵 ID を別途キーに混ぜる必要はない。
 *
 * ドメインを持たない最小の leaf モジュール。messages.ts と e2ee.ts の両方から
 * 使うため、循環 import を避けてここに置く (messages.ts が e2ee.ts を import する)。
 */

import { createHash } from "node:crypto";
import { TtlCache } from "./cache.js";

/** 復号済み平文をメモリに置く上限。#520 の性能目的 (再取得時の復号省略) と露出の折衷 */
export const DECRYPTED_MESSAGE_CACHE_TTL_MS = 10 * 60_000;

const decryptedMessageCache = new TtlCache<Record<string, unknown>>({
  ttlMs: DECRYPTED_MESSAGE_CACHE_TTL_MS,
  maxSize: 4_096,
});

/** キーには raw の種別とメタデータも入れ、どちらかが変わったら復号し直す */
export function decryptedMessageCacheKey(
  accountId: string,
  chatMid: string,
  message: Record<string, unknown>,
): string | null {
  if (message.id == null || !Array.isArray(message.chunks)) return null;
  const hash = createHash("sha256");
  for (const chunk of message.chunks as unknown[]) {
    let bytes: Uint8Array;
    if (typeof chunk === "string") bytes = Buffer.from(chunk, "utf-8");
    else if (chunk instanceof Uint8Array) bytes = chunk;
    else return null;
    hash.update(`${bytes.length}:`);
    hash.update(bytes);
  }
  try {
    hash.update(`${String(message.contentType ?? "")}:`);
    hash.update(JSON.stringify(message.contentMetadata ?? null));
  } catch {
    return null;
  }
  return `${accountId}:${chatMid}:${String(message.id)}:${hash.digest("base64url")}`;
}

/** 復号で変わったフィールドだけを取り出す (本文・種別・メタデータは必ず含める) */
export function decryptedFields(
  before: Record<string, unknown>,
  result: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(result)) {
    if (value !== before[key]) out[key] = value;
  }
  out.text = result.text;
  out.contentType = result.contentType;
  const meta = result.contentMetadata;
  out.contentMetadata = meta && typeof meta === "object" ? { ...meta } : meta;
  return out;
}

/** キャッシュから返すときは、呼び出し側が書き換えても残らないようメタデータを複製する */
export function withDecryptedFields(
  message: Record<string, unknown>,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  const meta = fields.contentMetadata;
  return {
    ...message,
    ...fields,
    contentMetadata: meta && typeof meta === "object" ? { ...meta } : meta,
  };
}

/** TTL 内の復号結果を返す。期限切れ・未登録は undefined */
export function getDecryptedFields(key: string): Record<string, unknown> | undefined {
  return decryptedMessageCache.get(key);
}

/** 復号結果を覚える。TTL の起点はこの set の時刻 (ヒット時の再 set はしない) */
export function setDecryptedFields(key: string, fields: Record<string, unknown>): void {
  decryptedMessageCache.set(key, fields);
}

/**
 * E2EE 認証失敗時の鍵クリアに連動して、そのチャットの復号キャッシュを消す (M9)。
 * 鍵が失効・再取得された後も旧鍵で復号した平文が残らないようにする。
 * 他チャット・他アカウントのエントリには触らない。消した件数を返す。
 */
export function clearDecryptedMessageCache(accountId: string, chatMid: string): number {
  return decryptedMessageCache.deleteByPrefix(`${accountId}:${chatMid}:`);
}
