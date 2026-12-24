/**
 * storage/chatStore/restore.ts — ローカルメッセージキャッシュ: 削除・取消・復元。
 *
 * storage/chatStore.ts から挙動を変えずに切り出したもの。
 */

import type { Message } from "@vyline/types";
import type { StoredChat, StoredMessage } from "../chatStoreTypes.js";
import {
  deleteStoredMessage,
  getDeletedMessageIds,
  isStoredMessageDeleted,
  markMessagesReadThrough,
  readStoredChatById,
  readStoredMessage,
  readStoredMessagesByIds,
  setStoredMessageSoftDeleted,
  readLocalReadPosition,
  writeLocalReadPosition,
  writeMessagesSyncedAt,
  writeStoredChat,
  writeStoredMessage,
  writeStoredMessages,
} from "../chatStoreRelational.js";
import { sqlite } from "../sqlite.js";
import {
  deferredWrites,
  dirty,
  ensureChatDbImported,
  getDb,
  hydrateMessage,
  memory,
  scheduleSave,
  snapshotFromStoredMessage,
} from "./state.js";
import { withoutDeletedPreview } from "./preview.js";

/** Merge content from Desktop history only when it repairs an unresolved encrypted row. */
export function mergeRestoredMessageContent(
  existing: StoredMessage,
  incoming: StoredMessage,
): StoredMessage | null {
  const currentType = String(existing.contentType).toUpperCase();
  const unresolved =
    currentType === "E2EE_UNAVAILABLE" ||
    ((!existing.text || !existing.text.trim()) && (currentType === "NONE" || currentType === "0"));
  if (!unresolved || !incoming.text?.trim()) return null;
  const contentMetadata = incoming.contentMetadata ?? existing.contentMetadata;
  return {
    ...existing,
    text: incoming.text,
    contentType: incoming.contentType,
    ...(contentMetadata !== undefined ? { contentMetadata } : {}),
    savedAt: incoming.savedAt,
  };
}

export async function insertRestoredMessages(
  accountId: string,
  chatMid: string,
  messages: StoredMessage[],
): Promise<number> {
  await ensureChatDbImported(accountId);
  const candidates = messages.filter((message) => message.chatMid === chatMid);
  if (!candidates.length) return 0;
  const ids = candidates.map((message) => message.id);
  const tombstoned = getDeletedMessageIds(accountId, chatMid, ids);
  const db = memory.get(accountId);
  const cachedChat = db?.messages[chatMid];
  const storedById = new Map(
    readStoredMessagesByIds(
      accountId,
      chatMid,
      ids.filter((id) => !cachedChat?.[id]),
    ).map((message) => [message.id, message] as const),
  );
  const fresh: StoredMessage[] = [];
  const repaired: StoredMessage[] = [];
  for (const message of candidates) {
    if (tombstoned.has(message.id)) continue;
    const existing = cachedChat?.[message.id] ?? storedById.get(message.id);
    if (!existing) {
      fresh.push(message);
      continue;
    }
    const merged = mergeRestoredMessageContent(existing, message);
    if (merged) repaired.push(merged);
  }
  const changed = [...fresh, ...repaired];
  if (!changed.length) return 0;
  const stamp = new Date().toISOString();
  sqlite
    .transaction(() => {
      writeStoredMessages(accountId, chatMid, changed);
      writeMessagesSyncedAt(accountId, chatMid, stamp);
    })
    .immediate();
  if (db) {
    const byChat = (db.messages[chatMid] ??= {});
    for (const message of changed) byChat[message.id] = message;
    db.meta.messagesSyncedAt = { ...db.meta.messagesSyncedAt, [chatMid]: stamp };
  }
  return changed.length;
}

/**
 * 自分が送った既読位置を、受信メッセージだけへ単調に反映する。
 * 相手が読んだ自分のメッセージの既読状態とは別の情報である。
 */
export function applyLocalReadWatermark(
  messages: Record<string, StoredMessage>,
  upToMessageId: string | undefined,
): string[] {
  if (!upToMessageId) return [];
  let upTo: bigint;
  try {
    upTo = BigInt(upToMessageId);
  } catch {
    return [];
  }
  const marked: string[] = [];
  for (const message of Object.values(messages)) {
    if (message.isMyMessage) continue;
    try {
      if (BigInt(message.id) <= upTo && message.seen !== true) {
        message.seen = true;
        marked.push(message.id);
      }
    } catch {
      /* non-numeric local IDs cannot be part of a server read range */
    }
  }
  return marked;
}

/** 既読リクエスト成功後、同じ地点以前の受信メッセージをDBへ単調に保存する。単一の write-through 経路。 */
export async function markStoredMessagesReadThrough(
  accountId: string,
  chatMid: string,
  messageId: string,
): Promise<void> {
  await ensureChatDbImported(accountId);
  const current = readLocalReadPosition(accountId, chatMid)?.messageId;
  try {
    if (current && BigInt(current) > BigInt(messageId)) return;
  } catch {
    /* replace malformed legacy cursor */
  }
  const at = new Date().toISOString();
  const db = memory.get(accountId);
  const chat = db?.chats[chatMid] ?? readStoredChatById(accountId, chatMid);
  if (chat) chat.unreadCount = 0;
  sqlite
    .transaction(() => {
      writeLocalReadPosition(accountId, chatMid, messageId, at);
      if (chat) writeStoredChat(accountId, chat);
      markMessagesReadThrough(accountId, chatMid, messageId);
    })
    .immediate();
  if (db) {
    applyLocalReadWatermark(db.messages[chatMid] ?? {}, messageId);
    db.meta.localReadUpTo = { ...db.meta.localReadUpTo, [chatMid]: { messageId, at } };
    if (chat) db.chats[chatMid] = chat;
  }
}

/** レコードは保持したまま、通常の取得結果からだけ隠す削除。復元可能。 */
export async function softDeleteMessage(
  accountId: string,
  chatMid: string,
  messageId: string,
): Promise<boolean> {
  const db = await getDb(accountId);
  const message = hydrateMessage(accountId, db, chatMid, messageId);
  if (!message) return false;
  if (!message.isDeleted) {
    message.isDeleted = true;
    message.deletedAt = new Date().toISOString();
    if (!setStoredMessageSoftDeleted(accountId, chatMid, messageId, true, message.deletedAt))
      return false;
  }
  return true;
}

export async function restoreDeletedMessage(
  accountId: string,
  chatMid: string,
  messageId: string,
): Promise<boolean> {
  const db = await getDb(accountId);
  const message = hydrateMessage(accountId, db, chatMid, messageId);
  if (!message || !message.isDeleted) return false;
  message.isDeleted = false;
  message.deletedAt = null;
  if (!setStoredMessageSoftDeleted(accountId, chatMid, messageId, false, null)) return false;
  return true;
}

/** push の DESTROY op で受け取った取消しを chatdb の該当メッセージへ反映 */
export async function markMessageRevoked(
  accountId: string,
  chatMid: string,
  messageId: string,
): Promise<void> {
  let db = memory.get(accountId);
  if (dirty.has(accountId)) db = await getDb(accountId);
  else await ensureChatDbImported(accountId);
  const stored =
    db?.messages[chatMid]?.[messageId] ??
    (!dirty.has(accountId) ? readStoredMessage(accountId, chatMid, messageId) : undefined);
  if (!stored) return;
  if (stored.messageState?.startsWith("revoked")) return;
  stored.revokedSnapshot = stored.revokedSnapshot ?? snapshotFromStoredMessage(stored);
  const prevState = stored.messageState ?? "normal";
  const entry = {
    state: prevState,
    text: stored.text,
    contentType: stored.contentType,
    updatedTime: Date.now(),
  };

  stored.messageState = stored.isMyMessage ? "revoked-by-self" : "revoked-by-other";
  stored.history = [...(stored.history ?? []), entry];
  stored.contentType = "UNSENT";
  stored.text = null;

  if (dirty.has(accountId)) scheduleSave(accountId, { messages: [[chatMid, [messageId]]] });
  else {
    sqlite.transaction(() => writeStoredMessage(accountId, chatMid, stored))();
    if (db) (db.messages[chatMid] ??= {})[messageId] = stored;
  }
}

/**
 * Local deletion keeps only an account/chat-scoped ID tombstone to reject future sync.
 * Existing backup files are separate copies and are not purged by this operation.
 */
export async function deleteRevokedMessage(
  accountId: string,
  chatMid: string,
  messageId: string,
): Promise<"deleted" | "not-found" | "not-revoked"> {
  await ensureChatDbImported(accountId);
  const db = memory.get(accountId);
  let updatedChat: StoredChat | undefined;
  const result = sqlite
    .transaction(() => {
      if (isStoredMessageDeleted(accountId, chatMid, messageId)) return "deleted" as const;
      const stored =
        db?.messages[chatMid]?.[messageId] ?? readStoredMessage(accountId, chatMid, messageId);
      if (!stored) return "not-found" as const;
      if (
        !stored.messageState?.startsWith("revoked") &&
        !stored.revokedSnapshot &&
        stored.contentType !== "UNSENT"
      ) {
        return "not-revoked" as const;
      }
      deleteStoredMessage(accountId, chatMid, messageId);
      const chat = db?.chats[chatMid] ?? readStoredChatById(accountId, chatMid);
      if (chat?.lastMessageId === messageId) {
        updatedChat = withoutDeletedPreview(accountId, chat);
        writeStoredChat(accountId, updatedChat);
      }
      return "deleted" as const;
    })
    .immediate();
  if (result === "deleted") {
    // Commit can fail after all statements succeed (for example, deferred constraints).
    if (db && updatedChat) db.chats[chatMid] = updatedChat;
    if (db?.messages[chatMid]) delete db.messages[chatMid][messageId];
    deferredWrites.get(accountId)?.messages.get(chatMid)?.delete(messageId);
  }
  return result;
}

/** Filter network results too: the service may merge raw RPC rows after its DB upsert. */
export async function filterLocallyDeletedMessages<T extends { id: string }>(
  accountId: string,
  chatMid: string,
  messages: T[],
): Promise<T[]> {
  await ensureChatDbImported(accountId);
  const deletedIds = getDeletedMessageIds(
    accountId,
    chatMid,
    messages.map((message) => message.id),
  );
  return messages.filter((message) => !deletedIds.has(message.id));
}

/** 取消し済みメッセージを元に戻す（ローカル永続化）。LINE サーバー側は元に戻せないため chatStore のみ更新 */
export async function restoreRevokedMessage(
  accountId: string,
  chatMid: string,
  messageId: string,
): Promise<{ text: string | null; contentType: string } | null> {
  let db = memory.get(accountId);
  if (dirty.has(accountId)) db = await getDb(accountId);
  else await ensureChatDbImported(accountId);
  const stored =
    db?.messages[chatMid]?.[messageId] ??
    (!dirty.has(accountId) ? readStoredMessage(accountId, chatMid, messageId) : undefined);
  if (!stored) return null;
  const snapshot = stored.revokedSnapshot;
  const lastNormal = stored.history?.length
    ? [...stored.history].reverse().find((h) => h.state === "normal" || h.state === "edited")
    : undefined;
  if (!snapshot && !lastNormal) return null;
  const restoredText = snapshot?.text ?? lastNormal?.text ?? null;
  const restoredContentType =
    snapshot?.contentType ?? lastNormal?.contentType ?? stored.contentType;
  const entry = {
    state: "normal" as const,
    text: stored.text,
    contentType: stored.contentType,
    updatedTime: Date.now(),
  };
  stored.messageState = (snapshot?.messageState ??
    lastNormal?.state ??
    "normal") as Message["messageState"];
  stored.history = [...(stored.history ?? []), entry];
  if (snapshot) stored.revokedSnapshot = snapshot;
  stored.text = restoredText;
  stored.contentType = restoredContentType;
  if (snapshot) {
    if (snapshot.contentMetadata !== undefined) stored.contentMetadata = snapshot.contentMetadata;
    if (snapshot.readCount !== undefined) stored.readCount = snapshot.readCount;
    if (snapshot.readBy !== undefined) stored.readBy = snapshot.readBy;
    if (snapshot.seen !== undefined) stored.seen = snapshot.seen;
    if (snapshot.relatedMessageId !== undefined) {
      stored.relatedMessageId = snapshot.relatedMessageId;
    }
    if (snapshot.stickerAnimated !== undefined) stored.stickerAnimated = snapshot.stickerAnimated;
    if (snapshot.stickerSticky !== undefined) stored.stickerSticky = snapshot.stickerSticky;
    if (snapshot.reactions !== undefined) stored.reactions = snapshot.reactions;
  }

  if (dirty.has(accountId)) scheduleSave(accountId, { messages: [[chatMid, [messageId]]] });
  else {
    sqlite.transaction(() => writeStoredMessage(accountId, chatMid, stored))();
    if (db) (db.messages[chatMid] ??= {})[messageId] = stored;
  }
  return { text: restoredText, contentType: restoredContentType };
}
