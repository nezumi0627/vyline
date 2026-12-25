/**
 * storage/chatStore/merge.ts — ローカルメッセージキャッシュ: 既読マージ・キャッシュウォーム・upsert。
 *
 * storage/chatStore.ts から挙動を変えずに切り出したもの。
 */

import { isDeepStrictEqual } from "node:util";
import type { StoredChat, StoredMessage } from "../chatStoreTypes.js";
import {
  getDeletedMessageIds,
  readStoredChatById,
  readStoredMessagesByIds,
  readLocalReadPosition,
  writeChatBoxOrder,
  writeChatSyncState,
  writeMessagesSyncedAt,
  writeStoredChat,
  writeStoredMessages,
} from "../chatStoreRelational.js";
import { sqlite } from "../sqlite.js";
import type { ChatDbMeta } from "./types.js";
import { dirty, ensureChatDbImported, getDb, memory, scheduleSave } from "./state.js";
import { withoutDeletedPreview } from "./preview.js";
import { applyLocalReadWatermark, markMessageRevoked, restoreDeletedMessage } from "./restore.js";
import { childLogger } from "../../logger.js";

const log = childLogger("chatStore");

/** 既読情報はサーバ応答の欠落で巻き戻さない。未読を既読へ昇格させるのは明示値だけにする。 */
export function mergeStoredReadState(
  previous: Pick<StoredMessage, "seen" | "readCount" | "readBy" | "readAtBy"> | undefined,
  incoming: Pick<StoredMessage, "seen" | "readCount" | "readBy" | "readAtBy">,
): Pick<StoredMessage, "seen" | "readCount" | "readBy" | "readAtBy"> {
  const readBy = [...new Set([...(previous?.readBy ?? []), ...(incoming.readBy ?? [])])];
  const readCount = Math.max(previous?.readCount ?? 0, incoming.readCount ?? 0, readBy.length);
  const readAtBy = { ...(previous?.readAtBy ?? {}) };
  for (const [readerMid, incomingAt] of Object.entries(incoming.readAtBy ?? {})) {
    const previousAt = readAtBy[readerMid];
    if (!previousAt) {
      readAtBy[readerMid] = incomingAt;
      continue;
    }
    const previousMs = Date.parse(previousAt);
    const incomingMs = Date.parse(incomingAt);
    // Preserve the first-read timestamp; later syncs can only confirm the same read.
    if (Number.isFinite(incomingMs) && Number.isFinite(previousMs) && incomingMs < previousMs) {
      readAtBy[readerMid] = incomingAt;
    }
  }
  return {
    ...(previous?.seen === true || incoming.seen === true ? { seen: true } : {}),
    ...(readCount > 0 ? { readCount } : {}),
    ...(readBy.length > 0 ? { readBy } : {}),
    ...(Object.keys(readAtBy).length > 0 ? { readAtBy } : {}),
  };
}

/** セッション復元直後にディスクをメモリへ載せる */
export async function warmAccountCache(accountId: string): Promise<void> {
  await ensureChatDbImported(accountId);
  log.debug({ accountId }, "chat database ready");
}

export async function upsertChats(
  accountId: string,
  chats: StoredChat[],
  meta?: Partial<Pick<ChatDbMeta, "boxOrder" | "lastOpRevision">>,
): Promise<void> {
  if (!dirty.has(accountId)) {
    await ensureChatDbImported(accountId);
    const db = memory.get(accountId);
    const stamp = new Date().toISOString();
    sqlite
      .transaction(() => {
        for (const incoming of chats) {
          const readUpTo = readLocalReadPosition(accountId, incoming.mid)?.messageId;
          const chat = withoutDeletedPreview(
            accountId,
            reconcileStoredUnreadWithReadPosition(incoming, readUpTo),
          );
          const existing = db?.chats[chat.mid] ?? readStoredChatById(accountId, chat.mid);
          if (existing) {
            const nameIsFallback =
              !chat.name || chat.name === chat.mid || chat.name === "(No Name)";
            if (nameIsFallback && existing.name) chat.name = existing.name;
          }
          writeStoredChat(accountId, chat);
          if (db) db.chats[chat.mid] = chat;
        }
        if (meta?.boxOrder) {
          writeChatBoxOrder(accountId, meta.boxOrder);
        }
        writeChatSyncState(accountId, meta?.lastOpRevision, stamp);
      })
      .immediate();
    if (db) {
      if (meta?.boxOrder) db.meta.boxOrder = meta.boxOrder;
      if (meta?.lastOpRevision != null) db.meta.lastOpRevision = meta.lastOpRevision;
      db.meta.chatsSyncedAt = stamp;
    }
    return;
  }
  const db = await getDb(accountId);
  for (const chat of chats) {
    const existing = db.chats[chat.mid];
    const readUpTo = db.meta.localReadUpTo?.[chat.mid]?.messageId;
    const incoming = reconcileStoredUnreadWithReadPosition(chat, readUpTo);
    if (!existing) {
      db.chats[chat.mid] = withoutDeletedPreview(accountId, incoming);
      continue;
    }
    const incomingTime = incoming.lastMessageTime ?? 0;
    const existingTime = existing.lastMessageTime ?? 0;
    const keepExistingLast = existingTime > incomingTime;
    const incomingNameIsFallback =
      !incoming.name || incoming.name === incoming.mid || incoming.name === "(No Name)";
    const incomingKindIsFallback = incoming.kind === "unknown";
    db.chats[chat.mid] = withoutDeletedPreview(accountId, {
      ...existing,
      ...incoming,
      name: incomingNameIsFallback && existing.name ? existing.name : incoming.name,
      kind: incomingKindIsFallback ? existing.kind : incoming.kind,
      hasMessages: existing.hasMessages || incoming.hasMessages,
      lastMessageTime: Math.max(existingTime, incomingTime),
      ...(keepExistingLast && existing.lastMessageId
        ? { lastMessageId: existing.lastMessageId }
        : incoming.lastMessageId
          ? { lastMessageId: incoming.lastMessageId }
          : existing.lastMessageId
            ? { lastMessageId: existing.lastMessageId }
            : {}),
      ...(keepExistingLast && existing.lastMessagePreview
        ? { lastMessagePreview: existing.lastMessagePreview }
        : incoming.lastMessagePreview
          ? { lastMessagePreview: incoming.lastMessagePreview }
          : existing.lastMessagePreview
            ? { lastMessagePreview: existing.lastMessagePreview }
            : {}),
      ...(existing.restoredHistory || incoming.restoredHistory ? { restoredHistory: true } : {}),
    });
  }
  if (meta?.boxOrder) db.meta.boxOrder = meta.boxOrder;
  if (meta?.lastOpRevision != null) db.meta.lastOpRevision = meta.lastOpRevision;
  db.meta.chatsSyncedAt = new Date().toISOString();
  scheduleSave(accountId, {
    chats: chats.map((chat) => chat.mid),
    syncState: true,
    boxOrder: Boolean(meta?.boxOrder),
  });
}

/** Persisted read position wins over a stale unread count for messages already read. */
export function reconcileStoredUnreadWithReadPosition<
  T extends {
    lastMessageId?: string | undefined;
    unreadCount?: number;
  },
>(chat: T, readUpTo?: string): T {
  if (chat.unreadCount == null || chat.unreadCount <= 0 || !readUpTo || !chat.lastMessageId)
    return chat;
  try {
    if (BigInt(readUpTo) >= BigInt(chat.lastMessageId)) return { ...chat, unreadCount: 0 };
  } catch {
    // Keep the LINE count if message ID ordering cannot be established.
  }
  return chat;
}

/**
 * JSON round-trip と等価な正規化を文字列化なしで行う。JSON.stringify +
 * JSON.parse は undefined 値のキーを落とし、配列内の undefined を null にし、
 * Date を ISO 文字列に、NaN / ±Infinity を null に、-0 を 0 にする。
 * ここでは同じ変換を構造走査で行う。upsert の変更判定は同期バッチのたびに
 * 全メッセージで走るため、往復の文字列化は無視できないコストだった
 * （500件で約 4.5ms → 約 0.3ms）。
 * StoredMessage に現れない値（循環参照・BigInt・Symbol キー）は対象外。
 * 深さ上限を超えた値はそのまま残す。誤判定が出ても「余計な書き込み」方向に
 * しか出ず、書き込み漏れは起きない。
 */
function stripUndefinedDeep(value: unknown, depth: number): unknown {
  if (Array.isArray(value)) {
    if (depth <= 0) return value;
    return value.map((entry) =>
      entry === undefined ? null : stripUndefinedDeep(entry, depth - 1),
    );
  }
  if (value !== null && typeof value === "object") {
    if (value instanceof Date) return value.toISOString();
    if (depth <= 0) return value;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === undefined) continue;
      out[key] = stripUndefinedDeep(entry, depth - 1);
    }
    return out;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  return value;
}

/** 読み戻し行は chatMid を持たず undefined 値のキーも落ちるため、比較前に同一形へ正規化する。 */
export function comparableStoredMessage(message: StoredMessage): Record<string, unknown> {
  const clone = stripUndefinedDeep(message, 32) as Record<string, unknown>;
  // 比較は同一 chatMid 内で行われるため、値ではなく形を揃えればよい。
  clone.chatMid = "";
  return clone;
}

function mergeIncomingStoredMessage(
  prev: StoredMessage | undefined,
  message: StoredMessage,
): StoredMessage {
  const prevRevoked =
    Boolean(prev?.revokedSnapshot) || Boolean(prev?.messageState?.startsWith("revoked"));
  const incomingRevoked =
    Boolean(message.revokedSnapshot) || Boolean(message.messageState?.startsWith("revoked"));
  const next: StoredMessage = {
    ...message,
    savedAt: prev?.savedAt ?? message.savedAt,
    // history は undefined キーを残すと Object.hasOwn 経由で history_present=1 になり、
    // 読み戻し側が [] を返して dedupe 比較が永久に不一致になる。値があるときだけ設定する。
    ...(prev?.history?.length
      ? { history: prev.history }
      : message.history?.length
        ? { history: message.history }
        : {}),
    ...mergeStoredReadState(prev, message),
    // Local deletion is user-owned state. A later server sync must not
    // resurrect the row; only restoreDeletedMessage may clear this flag.
    ...(prev?.isDeleted
      ? { isDeleted: true, deletedAt: prev.deletedAt ?? null }
      : message.isDeleted
        ? { isDeleted: true, deletedAt: message.deletedAt ?? null }
        : {}),
  };
  const revokedSnapshot = prev?.revokedSnapshot ?? message.revokedSnapshot;
  if (revokedSnapshot) next.revokedSnapshot = revokedSnapshot;
  if (prevRevoked && !incomingRevoked) {
    next.messageState =
      prev?.messageState ?? (prev?.isMyMessage ? "revoked-by-self" : "revoked-by-other");
    next.contentType = prev ? prev.contentType : message.contentType;
    next.text = prev ? prev.text : message.text;
  }
  // キー欠落・null で来たフィールドは「未提供」であり、保存済みの値を消す
  // 信号ではない。後着の不完全な行で完全な行を劣化させないよう引き継ぐ。
  // （キーがあり値が提供された場合は、そちらを正として採用する）
  if (!Object.hasOwn(message, "reactions") && prev?.reactions) {
    next.reactions = prev.reactions;
  }
  if (message.contentMetadata == null && prev?.contentMetadata) {
    next.contentMetadata = prev.contentMetadata;
  }
  if (!Object.hasOwn(message, "relatedMessageId") && prev?.relatedMessageId) {
    next.relatedMessageId = prev.relatedMessageId;
  }
  if (!Object.hasOwn(message, "stickerAnimated") && prev?.stickerAnimated !== undefined) {
    next.stickerAnimated = prev.stickerAnimated;
  }
  if (!Object.hasOwn(message, "stickerSticky") && prev?.stickerSticky !== undefined) {
    next.stickerSticky = prev.stickerSticky;
  }
  // プレースホルダ化した行の素の upsert で、保存済みの本文・型を劣化させない。
  // 復号予算の超過やリトライポイズンで未復号のまま返った行（E2EE_UNAVAILABLE）
  // や、写像の過程で本文を取りこぼした行（UNSENT / NONE / 0）が保存されると、
  // 以前読めていた本文が null に置き換わってしまうため、既存の本文を残す。
  // 本物の送信取消は DESTROY op の専用経路（markMessageRevoked）を通るため、
  // 素の upsert で来るプレースホルダは権威的な取消信号ではない。
  const incomingType = String(message.contentType).toUpperCase();
  const prevType = prev ? String(prev.contentType).toUpperCase() : "";
  const isPlaceholderType = (t: string) =>
    t === "E2EE_UNAVAILABLE" || t === "UNSENT" || t === "NONE" || t === "0";
  if (
    prev &&
    !message.text &&
    !incomingRevoked &&
    isPlaceholderType(incomingType) &&
    (prev.text || prev.contentMetadata || !isPlaceholderType(prevType))
  ) {
    if (prev.text) next.text = prev.text;
    // 型は、既存行に本文があるか、既存の型自体が実コンテンツの場合に引き継ぐ
    // （テキストメッセージの型は NONE/0 なので、本文の有無でも判定する）
    if (prev.text || !isPlaceholderType(prevType)) next.contentType = prev.contentType;
    if (prev.contentMetadata) next.contentMetadata = prev.contentMetadata;
  }
  return next;
}

/** ローカル既読位置はメモリ側が先に進むことがあるため、単調な大きい方を採用する。 */
function effectiveLocalReadPosition(
  sqliteCursor: string | undefined,
  memoryCursor: string | undefined,
): string | undefined {
  if (!memoryCursor) return sqliteCursor;
  if (!sqliteCursor) return memoryCursor;
  try {
    return BigInt(memoryCursor) > BigInt(sqliteCursor) ? memoryCursor : sqliteCursor;
  } catch {
    return sqliteCursor;
  }
}

export async function upsertMessages(
  accountId: string,
  chatMid: string,
  messages: StoredMessage[],
): Promise<void> {
  await ensureChatDbImported(accountId);
  const db = memory.get(accountId);
  const cachedChat = db?.messages[chatMid];
  const tombstoned = getDeletedMessageIds(
    accountId,
    chatMid,
    messages.map((m) => m.id),
  );
  const missingIds = messages
    .filter((message) => !cachedChat?.[message.id])
    .map((message) => message.id);
  const storedById = new Map(
    readStoredMessagesByIds(accountId, chatMid, missingIds).map(
      (message) => [message.id, message] as const,
    ),
  );
  const localReadMessageId = effectiveLocalReadPosition(
    readLocalReadPosition(accountId, chatMid)?.messageId,
    db?.meta.localReadUpTo?.[chatMid]?.messageId,
  );
  const prevs = new Map<string, StoredMessage | undefined>();
  const merged: StoredMessage[] = [];
  const mergedById: Record<string, StoredMessage> = {};
  for (const message of messages) {
    if (tombstoned.has(message.id)) continue;
    const prev = cachedChat?.[message.id] ?? storedById.get(message.id);
    prevs.set(message.id, prev);
    const next = mergeIncomingStoredMessage(prev, message);
    mergedById[next.id] = next;
    merged.push(next);
  }
  applyLocalReadWatermark(mergedById, localReadMessageId);
  const changed = merged.filter((next) => {
    const prev = prevs.get(next.id);
    return (
      !prev || !isDeepStrictEqual(comparableStoredMessage(prev), comparableStoredMessage(next))
    );
  });
  const stamp = new Date().toISOString();
  sqlite
    .transaction(() => {
      if (changed.length) writeStoredMessages(accountId, chatMid, changed);
      writeMessagesSyncedAt(accountId, chatMid, stamp);
    })
    .immediate();
  if (db) {
    const byChat = (db.messages[chatMid] ??= {});
    for (const next of changed) byChat[next.id] = next;
    db.meta.messagesSyncedAt = { ...db.meta.messagesSyncedAt, [chatMid]: stamp };
  }
}
