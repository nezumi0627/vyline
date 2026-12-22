/**
 * storage/chatStore/read.ts — ローカルメッセージキャッシュ: メッセージ・チャット読取・ブートストラップ。
 *
 * storage/chatStore.ts から挙動を変えずに切り出したもの。
 */

import type { Chat, Message } from "@vyline/types";
import type { StoredChat, StoredMessage } from "../chatStoreTypes.js";
import {
  getDeletedMessageIds,
  readChatMeta,
  readStoredChats,
  readLatestIncomingMessageIds as readStoredLatestIncomingMessageIds,
  readStoredMessage,
  readStoredMessagesByIds,
  scanStoredMessageRows,
  searchStoredMessageRows,
} from "../chatStoreRelational.js";
import { sqlite } from "../sqlite.js";
import type { ChatDb, ChatDbMeta } from "./types.js";
import {
  BOOTSTRAP_MSG_LIMIT,
  BOOTSTRAP_TOP_CHATS,
  deferredWrites,
  dirty,
  ensureChatDbImported,
  flushDb,
  getDb,
} from "./state.js";
import {
  compareMessagesNewestFirst,
  withLatestStoredPreview,
  withReadableTypePreview,
} from "./preview.js";

export async function getMessageHistory(
  accountId: string,
  chatMid: string,
  messageId: string,
): Promise<Message["history"]> {
  if (dirty.has(accountId))
    return (await getDb(accountId)).messages[chatMid]?.[messageId]?.history ?? [];
  await ensureChatDbImported(accountId);
  return sqlite
    .query(
      `SELECT state, text, content_type AS contentType, updated_time AS updatedTime
    FROM chat_message_history_v2 WHERE account_id=? AND chat_mid=? AND message_id=? ORDER BY position`,
    )
    .all(accountId, chatMid, messageId) as Message["history"];
}

export async function getMessages(
  accountId: string,
  chatMid: string,
  limit: number,
  opts?: { beforeMessageId?: string; beforeDeliveredTime?: number; includeDeleted?: boolean },
): Promise<StoredMessage[]> {
  const pageLimit = Math.max(0, Math.floor(limit));
  if (pageLimit === 0) return [];
  if (!dirty.has(accountId)) await ensureChatDbImported(accountId);
  const pending = deferredWrites.get(accountId);
  const pendingIds = pending?.messages.get(chatMid);
  if (dirty.has(accountId) && pending?.full) {
    const cached = (await getDb(accountId)).messages[chatMid] ?? {};
    const before = opts?.beforeDeliveredTime;
    const beforeId = opts?.beforeMessageId;
    return Object.values(cached)
      .filter((message) => {
        if (!opts?.includeDeleted && message.isDeleted) return false;
        if (before == null) return true;
        if (message.createdTime < before) return true;
        if (message.createdTime > before || beforeId == null) return false;
        return compareMessagesNewestFirst(message, { id: beforeId, createdTime: before }) > 0;
      })
      .sort(compareMessagesNewestFirst)
      .slice(0, pageLimit);
  }
  const queryLimit = pageLimit + (dirty.has(accountId) ? (pendingIds?.size ?? 0) : 0);
  const beforeTime = opts?.beforeDeliveredTime;
  const beforeId = opts?.beforeMessageId;
  let rows: Array<{ message_id: string }>;
  if (beforeTime == null) {
    rows = sqlite
      .query(
        `SELECT message_id FROM chat_messages_v2
      WHERE account_id = ? AND chat_mid = ? AND (? = 1 OR is_deleted = 0)
      ORDER BY created_time DESC, CASE WHEN message_id GLOB '*[^0-9]*' OR message_id = ''
        THEN 1 ELSE 0 END DESC,
        CASE WHEN message_id GLOB '*[^0-9]*' OR message_id = '' THEN 0 ELSE length(message_id) END DESC,
        message_id DESC LIMIT ?`,
      )
      .all(accountId, chatMid, Number(Boolean(opts?.includeDeleted)), queryLimit) as Array<{
      message_id: string;
    }>;
  } else {
    if (beforeId == null) {
      rows = sqlite
        .query(
          `SELECT message_id FROM chat_messages_v2 WHERE account_id = ? AND chat_mid = ? AND (? = 1 OR is_deleted = 0) AND created_time < ?
          ORDER BY created_time DESC, CASE WHEN message_id GLOB '*[^0-9]*' OR message_id = ''
            THEN 1 ELSE 0 END DESC,
            CASE WHEN message_id GLOB '*[^0-9]*' OR message_id = '' THEN 0 ELSE length(message_id) END DESC,
            message_id DESC LIMIT ?`,
        )
        .all(
          accountId,
          chatMid,
          Number(Boolean(opts?.includeDeleted)),
          beforeTime,
          queryLimit,
        ) as Array<{ message_id: string }>;
    } else if (/^\d+$/.test(beforeId)) {
      rows = sqlite
        .query(
          `SELECT message_id FROM chat_messages_v2 WHERE account_id = ? AND chat_mid = ? AND (? = 1 OR is_deleted = 0)
          AND (created_time < ? OR (created_time = ? AND
            (message_id != '' AND message_id NOT GLOB '*[^0-9]*' AND (length(message_id) < length(?) OR
              (length(message_id) = length(?) AND message_id < ?)))))
          ORDER BY created_time DESC, CASE WHEN message_id GLOB '*[^0-9]*' OR message_id = ''
            THEN 1 ELSE 0 END DESC,
            CASE WHEN message_id GLOB '*[^0-9]*' OR message_id = '' THEN 0 ELSE length(message_id) END DESC,
            message_id DESC LIMIT ?`,
        )
        .all(
          accountId,
          chatMid,
          Number(Boolean(opts?.includeDeleted)),
          beforeTime,
          beforeTime,
          beforeId,
          beforeId,
          beforeId,
          queryLimit,
        ) as Array<{ message_id: string }>;
    } else {
      rows = sqlite
        .query(
          `SELECT message_id FROM chat_messages_v2 WHERE account_id = ? AND chat_mid = ? AND (? = 1 OR is_deleted = 0)
          AND (created_time < ? OR (created_time = ? AND
            (message_id = '' OR message_id GLOB '*[^0-9]*') AND message_id < ? OR
            (created_time = ? AND message_id != '' AND message_id NOT GLOB '*[^0-9]*')))
          ORDER BY created_time DESC, CASE WHEN message_id GLOB '*[^0-9]*' OR message_id = ''
            THEN 1 ELSE 0 END DESC,
            CASE WHEN message_id GLOB '*[^0-9]*' OR message_id = '' THEN 0 ELSE length(message_id) END DESC,
            message_id DESC LIMIT ?`,
        )
        .all(
          accountId,
          chatMid,
          Number(Boolean(opts?.includeDeleted)),
          beforeTime,
          beforeTime,
          beforeId,
          beforeTime,
          queryLimit,
        ) as Array<{ message_id: string }>;
    }
  }
  const messages = readStoredMessagesByIds(
    accountId,
    chatMid,
    rows.map((row) => row.message_id),
  );
  if (!dirty.has(accountId) || !pendingIds?.size) return messages.slice(0, pageLimit);

  const byId = new Map(
    messages
      .filter((message) => !pendingIds.has(message.id))
      .map((message) => [message.id, message]),
  );
  const cached = (await getDb(accountId)).messages[chatMid] ?? {};
  const before = opts?.beforeDeliveredTime;
  const cursorId = opts?.beforeMessageId;
  for (const id of pendingIds) {
    const message = cached[id];
    if (!message) continue;
    if (
      before == null ||
      message.createdTime < before ||
      (message.createdTime === before &&
        cursorId != null &&
        compareMessagesNewestFirst(message, { id: cursorId, createdTime: before }) > 0)
    ) {
      byId.set(id, message);
    }
  }
  return [...byId.values()].sort(compareMessagesNewestFirst).slice(0, pageLimit);
}

export async function findStoredMessageById(
  accountId: string,
  messageId: string,
): Promise<{ chatMid: string; message: StoredMessage } | null> {
  if (dirty.has(accountId)) {
    const db = await getDb(accountId);
    for (const [chatMid, messages] of Object.entries(db.messages)) {
      const message = messages[messageId];
      if (message) return { chatMid, message };
    }
    return null;
  }

  await ensureChatDbImported(accountId);
  const row = sqlite
    .query(
      `SELECT chat_mid FROM chat_messages_v2
    WHERE account_id = ? AND message_id = ? LIMIT 1`,
    )
    .get(accountId, messageId) as { chat_mid: string } | null;
  const message = row ? readStoredMessage(accountId, row.chat_mid, messageId) : undefined;
  return row && message ? { chatMid: row.chat_mid, message } : null;
}

function storedChatToChat(stored: StoredChat): Chat {
  const chat: Chat = {
    mid: stored.mid,
    name: stored.name,
    hasMessages: stored.hasMessages,
    kind: stored.kind,
    lastMessageTime: stored.lastMessageTime ?? 0,
  };
  if (stored.lastMessageId) chat.lastMessageId = stored.lastMessageId;
  if (stored.thumbnailUrl) chat.thumbnailUrl = stored.thumbnailUrl;
  if (stored.lastMessagePreview) chat.lastMessagePreview = stored.lastMessagePreview;
  if (stored.unreadCount != null) chat.unreadCount = stored.unreadCount;
  if (stored.isOfficial) chat.isOfficial = true;
  if (stored.restoredHistory) chat.restoredHistory = true;
  return chat;
}

function storedMessageToMessage(stored: StoredMessage, chatMid: string): Message {
  // Older Android/iOS restores stored received group messages with to=self MID.
  // Normalize on read so already-imported histories become visible immediately
  // after upgrading, without requiring users to delete or re-import chatdb.
  const to = chatMid.startsWith("c") || chatMid.startsWith("r") ? chatMid : stored.to;
  const msg: Message = {
    id: stored.id,
    from: stored.from,
    to,
    text: stored.text,
    contentType: stored.contentType,
    createdTime: stored.createdTime,
    isMyMessage: stored.isMyMessage,
    contentMetadata: stored.contentMetadata ?? null,
    messageState: stored.messageState ?? "normal",
  };
  if (stored.history) msg.history = stored.history;
  if (stored.revokedSnapshot) msg.revokedSnapshot = stored.revokedSnapshot;
  if (stored.readCount != null) msg.readCount = stored.readCount;
  if (stored.readBy) msg.readBy = stored.readBy;
  if (stored.seen != null) msg.seen = stored.seen;
  if (stored.relatedMessageId) msg.relatedMessageId = stored.relatedMessageId;
  if (stored.stickerAnimated) msg.stickerAnimated = true;
  if (stored.stickerSticky) msg.stickerSticky = true;
  if (stored.reactions?.length) msg.reactions = stored.reactions;
  return msg;
}

const MESSAGE_SEARCH_RESULT_LIMIT = 100;
const MESSAGE_REGEX_SCAN_LIMIT = 1_000;

/** SQLite-backed search over the complete local chat history; regex scans are bounded. */
export async function searchStoredMessages(
  accountId: string,
  chatMid: string,
  query: string,
  regexMode = false,
): Promise<{ messages: Message[]; truncated: boolean }> {
  await ensureChatDbImported(accountId);
  const value = query.trim();
  if (!value || value.length > 256) throw new Error("検索語は1〜256文字で入力してください");

  let ids: string[];
  let truncated = false;
  if (regexMode) {
    // Bound both candidate count and regex complexity to avoid blocking the backend
    // with catastrophic backtracking. The accepted subset still supports common
    // anchors, character classes, alternation and one quantifier.
    if (/\\[1-9]|\\k[<']|\(\?[=!<]|\)[+*?{]/.test(value)) {
      throw new Error("この正規表現は安全のため使用できません（後方参照・先読み・入れ子量指定）");
    }
    const quantifiers = value.match(/(?<!\\)(?:[+*?]|\{\d+(?:,\d*)?\})/g) ?? [];
    if (quantifiers.length > 1 || /\{\d{3,}(?:,\d*)?\}/.test(value)) {
      throw new Error("正規表現の量指定は1つまで、上限は99です");
    }
    let pattern: RegExp;
    try {
      pattern = new RegExp(value, "i");
    } catch {
      throw new Error("正規表現の書式が正しくありません");
    }
    const candidates = scanStoredMessageRows(accountId, chatMid, MESSAGE_REGEX_SCAN_LIMIT + 1);
    truncated = candidates.length > MESSAGE_REGEX_SCAN_LIMIT;
    const matched = candidates
      .slice(0, MESSAGE_REGEX_SCAN_LIMIT)
      .filter((row) => typeof row.text === "string" && pattern.test(row.text.slice(0, 8_000)))
      .map((row) => row.message_id);
    truncated ||= matched.length > MESSAGE_SEARCH_RESULT_LIMIT;
    ids = matched.slice(0, MESSAGE_SEARCH_RESULT_LIMIT);
  } else {
    const rows = searchStoredMessageRows(
      accountId,
      chatMid,
      value,
      MESSAGE_SEARCH_RESULT_LIMIT + 1,
    );
    truncated = rows.length > MESSAGE_SEARCH_RESULT_LIMIT;
    ids = rows.slice(0, MESSAGE_SEARCH_RESULT_LIMIT).map((row) => row.message_id);
  }

  const tombstoned = getDeletedMessageIds(accountId, chatMid, ids);
  const messages = readStoredMessagesByIds(accountId, chatMid, ids)
    .filter((message) => !tombstoned.has(message.id))
    .map((message) => storedMessageToMessage(message, chatMid));
  return { messages, truncated };
}

/** Desktop 準拠: boxOrder 順、無ければ lastMessageTime 降順 */
export async function getStoredChats(accountId: string): Promise<Chat[]> {
  let chats: StoredChat[];
  let metadata: ChatDbMeta;
  if (dirty.has(accountId)) {
    const db = await getDb(accountId);
    chats = Object.values(db.chats);
    metadata = db.meta;
  } else {
    await ensureChatDbImported(accountId);
    chats = readStoredChats(accountId);
    metadata = readChatMeta(accountId) as ChatDbMeta;
  }
  if (chats.length === 0) return [];

  const order = metadata.boxOrder ?? [];
  const byMid = new Map(chats.map((c) => [c.mid, c]));
  const result: Chat[] = [];
  const seen = new Set<string>();

  for (const mid of order) {
    const c = byMid.get(mid);
    if (!c) continue;
    result.push(
      storedChatToChat(withLatestStoredPreview(accountId, withReadableTypePreview(accountId, c))),
    );
    seen.add(mid);
  }

  const tail = chats
    .filter((c) => !seen.has(c.mid))
    .sort((a, b) => (b.lastMessageTime ?? 0) - (a.lastMessageTime ?? 0));

  for (const c of tail) {
    result.push(
      storedChatToChat(withLatestStoredPreview(accountId, withReadableTypePreview(accountId, c))),
    );
  }
  return result;
}

export async function getStoredMessages(
  accountId: string,
  chatMid: string,
  limit: number,
  opts?: { beforeMessageId?: string; beforeDeliveredTime?: number; includeDeleted?: boolean },
): Promise<Message[]> {
  const stored = await getMessages(accountId, chatMid, limit, opts);
  return stored.map((message) => storedMessageToMessage(message, chatMid));
}

export async function getLatestIncomingMessageIds(
  accountId: string,
): Promise<Record<string, string>> {
  await ensureChatDbImported(accountId);
  await flushDb(accountId);
  return readStoredLatestIncomingMessageIds(accountId);
}

/** Compatibility snapshot for existing JSON backup readers. */
export async function exportChatDb(accountId: string): Promise<ChatDb> {
  const db = await getDb(accountId);
  return {
    meta: {
      ...db.meta,
      ...(db.meta.messagesSyncedAt ? { messagesSyncedAt: { ...db.meta.messagesSyncedAt } } : {}),
    },
    chats: { ...db.chats },
    messages: Object.fromEntries(
      Object.entries(db.messages).map(([chatMid, messages]) => [chatMid, { ...messages }]),
    ),
  };
}

export type BootstrapPayload = {
  chats: Chat[];
  messagesByChat: Record<string, Message[]>;
  syncedAt: string | null;
  chatsSyncedAt: string | null;
};

/** 起動時一括 hydrate（Desktop ローカル DB 相当） */
export async function getBootstrapPayload(accountId: string): Promise<BootstrapPayload> {
  const meta = await getCacheMeta(accountId);
  const chats = await getStoredChats(accountId);
  const messagesByChat: Record<string, Message[]> = {};

  const topMids = chats
    .filter((c) => c.hasMessages)
    .slice(0, BOOTSTRAP_TOP_CHATS)
    .map((c) => c.mid);

  for (const mid of topMids) {
    messagesByChat[mid] = await getStoredMessages(accountId, mid, BOOTSTRAP_MSG_LIMIT);
  }

  return {
    chats,
    messagesByChat,
    syncedAt: meta.chatsSyncedAt ?? null,
    chatsSyncedAt: meta.chatsSyncedAt ?? null,
  };
}

export async function getCacheMeta(accountId: string): Promise<ChatDbMeta> {
  if (dirty.has(accountId)) return { ...(await getDb(accountId)).meta };
  await ensureChatDbImported(accountId);
  const meta = readChatMeta(accountId) as ChatDbMeta;
  return { ...meta };
}
