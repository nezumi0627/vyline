/**
 * storage/chatStore/import.ts — ローカルメッセージキャッシュ: DB インポート・マージ・再構築。
 *
 * storage/chatStore.ts から挙動を変えずに切り出したもの。
 */

import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Database } from "bun:sqlite";
import { dirname, join } from "node:path";
import { accountFile } from "../accountDirs.js";
import {
  getDeletedMessageIds,
  isStoredMessageDeleted,
  readChatMeta,
  readStoredChatById,
  readStoredChats,
  readLatestStoredMessage,
  writeChatMeta,
  writeStoredChat,
  writeStoredMessages,
} from "../chatStoreRelational.js";
import { sqlite } from "../sqlite.js";
import type { StoredMessage } from "../chatStoreTypes.js";
import type { ChatDb, ChatDbMergeResult, ChatDbMeta, ChatDbRecords } from "./types.js";
import { dirty, ensureChatDbImported, flushDb, getDb, memory, scheduleSave } from "./state.js";
import {
  compareMessagesOldestFirst,
  previewForMessage,
  shouldPreserveResolvedLastMessagePreview,
  withoutDeletedPreview,
} from "./preview.js";
import { mergeStoredReadState } from "./merge.js";
import { applyLocalReadWatermark } from "./restore.js";

export async function importChatDb(
  accountId: string,
  data: Pick<ChatDb, "meta" | "chats" | "messages">,
): Promise<{ chats: number; messages: number }> {
  await flushDb(accountId);
  if (dirty.has(accountId)) throw new Error("chat database could not be flushed before restore");
  await ensureChatDbImported(accountId);
  const meta = readChatMeta(accountId) as ChatDbMeta;
  let chatCount = 0;
  let messageCount = 0;
  const importedChatMids = new Set(Object.keys(data.messages ?? {}));
  // tombstone 判定も書き込みもチャット単位にまとめる。1件ずつ writeStoredMessage
  // を呼ぶと、件数分の loadMessageBatch（5クエリ）と FTS メンテナンスが走る。
  const writable: Record<string, StoredMessage[]> = {};
  for (const [chatMid, messages] of Object.entries(data.messages ?? {})) {
    const values = Object.values(messages);
    const tombstoned = getDeletedMessageIds(
      accountId,
      chatMid,
      values.map((message) => message.id),
    );
    const kept: StoredMessage[] = [];
    for (const message of values) {
      if (tombstoned.has(message.id)) continue;
      applyLocalReadWatermark({ [message.id]: message }, meta.localReadUpTo?.[chatMid]?.messageId);
      kept.push(message);
      messageCount++;
    }
    if (kept.length) writable[chatMid] = kept;
  }

  sqlite
    .transaction(() => {
      for (const chat of Object.values(data.chats ?? {})) {
        writeStoredChat(accountId, withoutDeletedPreview(accountId, chat));
        chatCount++;
      }
      for (const [chatMid, messages] of Object.entries(writable)) {
        writeStoredMessages(accountId, chatMid, messages);
      }
      for (const chatMid of importedChatMids) {
        const latest = readLatestStoredMessage(accountId, chatMid);
        if (!latest) continue;
        const existing = data.chats?.[chatMid] ??
          readStoredChatById(accountId, chatMid) ?? {
            mid: chatMid,
            name: chatMid,
            kind: "direct" as const,
            hasMessages: false,
            updatedAt: latest.savedAt,
          };
        writeStoredChat(accountId, {
          ...existing,
          hasMessages: true,
          lastMessageTime: latest.createdTime,
          lastMessageId: latest.id,
          lastMessagePreview: previewForMessage(latest),
        });
      }
      if (data.meta?.boxOrder) meta.boxOrder = data.meta.boxOrder;
      if (data.meta?.chatsSyncedAt) meta.chatsSyncedAt = data.meta.chatsSyncedAt;
      meta.messagesSyncedAt = meta.messagesSyncedAt ?? {};
      Object.assign(meta.messagesSyncedAt, data.meta?.messagesSyncedAt ?? {});
      writeChatMeta(accountId, meta);
    })
    .immediate();
  memory.delete(accountId);
  return { chats: chatCount, messages: messageCount };
}

/** 外部履歴を追加専用でマージする。既存メッセージは上書きしないため再実行できる。 */
export function mergeChatDbRecords(
  target: ChatDbRecords,
  incoming: ChatDbRecords,
): ChatDbMergeResult {
  let importedChats = 0;
  let skippedChats = 0;
  let importedMessages = 0;
  let skippedMessages = 0;

  for (const [mid, incomingChat] of Object.entries(incoming.chats ?? {})) {
    const existing = target.chats[mid];
    if (!existing) {
      target.chats[mid] = incomingChat;
      importedChats++;
      continue;
    }

    skippedChats++;
    const incomingIsNewer = (incomingChat.lastMessageTime ?? 0) > (existing.lastMessageTime ?? 0);
    const incomingKindShouldWin =
      incomingChat.kind !== "unknown" &&
      (existing.kind === "unknown" ||
        ((mid.startsWith("c") || mid.startsWith("r")) && incomingChat.kind === "group"));
    target.chats[mid] = {
      ...existing,
      kind: incomingKindShouldWin ? incomingChat.kind : existing.kind,
      hasMessages: existing.hasMessages || incomingChat.hasMessages,
      ...(existing.restoredHistory || incomingChat.restoredHistory
        ? { restoredHistory: true }
        : {}),
      lastMessageTime: Math.max(existing.lastMessageTime ?? 0, incomingChat.lastMessageTime ?? 0),
      ...(incomingIsNewer && incomingChat.lastMessageId
        ? { lastMessageId: incomingChat.lastMessageId }
        : {}),
      ...(incomingIsNewer && incomingChat.lastMessagePreview
        ? { lastMessagePreview: incomingChat.lastMessagePreview }
        : {}),
      ...(existing.name === existing.mid && incomingChat.name ? { name: incomingChat.name } : {}),
    };
  }

  for (const [chatMid, incomingMessages] of Object.entries(incoming.messages ?? {})) {
    const targetMessages = target.messages[chatMid] ?? {};
    for (const [id, incomingMessage] of Object.entries(incomingMessages)) {
      const existing = targetMessages[id];
      if (existing) {
        // 通常同期を優先しつつ、iOS側にしかない本文・メディア情報は欠損補完する。
        targetMessages[id] = {
          ...incomingMessage,
          ...existing,
          ...mergeStoredReadState(existing, incomingMessage),
          text: existing.text ?? incomingMessage.text,
          contentType:
            existing.contentType && existing.contentType !== "NONE"
              ? existing.contentType
              : incomingMessage.contentType,
          contentMetadata: {
            ...(incomingMessage.contentMetadata ?? {}),
            ...(existing.contentMetadata ?? {}),
          },
          createdTime:
            Number.isFinite(existing.createdTime) && existing.createdTime > 0
              ? existing.createdTime
              : incomingMessage.createdTime,
          savedAt: existing.savedAt || incomingMessage.savedAt,
          ...(existing.isDeleted || incomingMessage.isDeleted
            ? {
                isDeleted: existing.isDeleted ?? incomingMessage.isDeleted,
                deletedAt: existing.deletedAt ?? incomingMessage.deletedAt,
              }
            : {}),
        };
        skippedMessages++;
        continue;
      }
      targetMessages[id] = incomingMessage;
      importedMessages++;
    }

    target.messages[chatMid] = targetMessages;
  }

  rebuildChatDbRecords(target);
  return { importedChats, skippedChats, importedMessages, skippedMessages };
}

/**
 * iOS復元・通常同期で混在したレコードを、複合時刻順と実メッセージの最新値で正規化する。
 * レコードは削除せず、同一IDは既存の正本を保持する。
 */
export function rebuildChatDbRecords(target: ChatDbRecords): { chats: number; messages: number } {
  let messages = 0;
  const allMids = new Set([...Object.keys(target.chats), ...Object.keys(target.messages)]);
  for (const chatMid of allMids) {
    const byChat = target.messages[chatMid] ?? {};
    // Repair legacy restore records in-place as well. LINE group/room messages
    // always target the chat MID, regardless of who sent them.
    if (chatMid.startsWith("c") || chatMid.startsWith("r")) {
      for (const message of Object.values(byChat)) message.to = chatMid;
    }
    const ordered = Object.values(byChat).sort(compareMessagesOldestFirst);
    target.messages[chatMid] = Object.fromEntries(ordered.map((message) => [message.id, message]));
    messages += ordered.length;
    const latest = ordered.at(-1);
    if (!latest) continue;
    const existing = target.chats[chatMid];
    const preview = previewForMessage(latest);
    const preservedPreview =
      existing &&
      shouldPreserveResolvedLastMessagePreview(existing, {
        lastMessageId: latest.id,
        lastMessageTime: latest.createdTime,
        lastMessagePreview: preview,
      })
        ? existing.lastMessagePreview
        : preview;
    target.chats[chatMid] = {
      mid: chatMid,
      name: existing?.name || chatMid,
      kind: existing?.kind ?? "direct",
      hasMessages: true,
      lastMessageTime: latest.createdTime,
      lastMessageId: latest.id,
      ...(preservedPreview ? { lastMessagePreview: preservedPreview } : {}),
      ...(existing?.thumbnailUrl ? { thumbnailUrl: existing.thumbnailUrl } : {}),
      ...(existing?.unreadCount != null ? { unreadCount: existing.unreadCount } : {}),
      ...(existing?.isOfficial != null ? { isOfficial: existing.isOfficial } : {}),
      ...(existing?.restoredHistory ? { restoredHistory: true } : {}),
      updatedAt: existing?.updatedAt ?? latest.savedAt,
    };
  }
  return { chats: Object.keys(target.chats).length, messages };
}

/** iOS / 外部履歴復元用の永続マージ。 */
export async function mergeImportedChatDb(
  accountId: string,
  incoming: ChatDbRecords,
): Promise<ChatDbMergeResult> {
  const db = await getDb(accountId);

  const filtered: ChatDbRecords = { chats: incoming.chats, messages: {} };
  let deletedCount = 0;
  for (const [mid, messages] of Object.entries(incoming.messages ?? {})) {
    const entries = Object.entries(messages);
    const tombstoned = getDeletedMessageIds(
      accountId,
      mid,
      entries.map(([, message]) => message.id),
    );
    filtered.messages[mid] = Object.fromEntries(
      entries.filter(([, message]) => {
        if (!tombstoned.has(message.id)) return true;
        deletedCount++;
        return false;
      }),
    );
  }
  const result = mergeChatDbRecords(db, filtered);
  result.skippedMessages += deletedCount;
  for (const chat of Object.values(db.chats))
    db.chats[chat.mid] = withoutDeletedPreview(accountId, chat);
  const messageWrites = new Map<string, Set<string>>();
  for (const [chatMid, messages] of Object.entries(incoming.messages ?? {})) {
    messageWrites.set(chatMid, new Set(Object.keys(messages)));
  }
  for (const [chatMid, messages] of Object.entries(db.messages)) {
    const marked = applyLocalReadWatermark(messages, db.meta.localReadUpTo?.[chatMid]?.messageId);
    if (marked.length) {
      let ids = messageWrites.get(chatMid);
      if (!ids) messageWrites.set(chatMid, (ids = new Set()));
      for (const id of marked) ids.add(id);
    }
  }
  if (result.importedChats > 0 || result.importedMessages > 0) {
    const chats = new Set([
      ...Object.keys(incoming.chats ?? {}),
      ...Object.keys(incoming.messages ?? {}),
      ...Object.keys(db.messages),
    ]);
    scheduleSave(accountId, {
      chats,
      messages: [...messageWrites].map(([mid, ids]) => [mid, ids] as const),
    });
  }
  return result;
}

/** チャット要約と索引上の最新位置を再構築する。本文履歴には触れない。 */
export async function rebuildAccountChatDb(
  accountId: string,
): Promise<{ chats: number; messages: number; backupFile: string }> {
  await flushDb(accountId);
  if (dirty.has(accountId)) {
    throw new Error("chat database could not be flushed before rebuild");
  }
  await ensureChatDbImported(accountId);
  const chats = readStoredChats(accountId);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupFile = `chatdb.before-rebuild-${stamp}-${randomUUID().slice(0, 8)}.sqlite`;
  const backupPath = accountFile(accountId, backupFile);
  await mkdir(dirname(backupPath), { recursive: true });
  // Rebuild changes only derived chat summaries. Preserve summaries and metadata
  // in a small SQLite snapshot without loading message history into memory.
  const backup = new Database(backupPath);
  try {
    backup.exec("CREATE TABLE snapshot_info (account_id TEXT NOT NULL, created_at TEXT NOT NULL)");
    backup.query("INSERT INTO snapshot_info VALUES (?,?)").run(accountId, new Date().toISOString());
    for (const table of [
      "chat_records_v2",
      "chat_account_state_v2",
      "chat_box_order_v2",
      "chat_messages_synced_v2",
      "chat_local_read_v2",
    ]) {
      const columns = sqlite.query(`PRAGMA main.table_info('${table}')`).all() as Array<{
        name: string;
        type: string;
      }>;
      backup.exec(
        `CREATE TABLE ${table} (${columns
          .map((column) => `"${column.name}" ${column.type || ""}`.trim())
          .join(",")})`,
      );
      const rows = sqlite
        .query(`SELECT * FROM main.${table} WHERE account_id=?`)
        .all(accountId) as Array<Record<string, unknown>>;
      if (rows.length === 0) continue;
      const names = columns.map((column) => `"${column.name}"`).join(",");
      const placeholders = columns.map(() => "?").join(",");
      const insert = backup.query(`INSERT INTO ${table} (${names}) VALUES (${placeholders})`);
      const insertRows = backup.transaction(() => {
        for (const row of rows) {
          const values = columns.map((column) => row[column.name]) as Array<
            string | number | bigint | boolean | null | Uint8Array
          >;
          insert.run(...values);
        }
      });
      insertRows();
    }
  } finally {
    backup.close();
  }
  const messageCount = (
    sqlite
      .query("SELECT COUNT(*) AS count FROM chat_messages_v2 WHERE account_id=?")
      .get(accountId) as { count: number }
  ).count;
  sqlite
    .transaction(() => {
      for (const chat of chats) {
        const latest = readLatestStoredMessage(accountId, chat.mid);
        if (!latest) continue;
        writeStoredChat(accountId, {
          ...chat,
          hasMessages: true,
          lastMessageTime: latest.createdTime,
          lastMessageId: latest.id,
          lastMessagePreview: previewForMessage(latest),
        });
      }
    })
    .immediate();
  memory.delete(accountId);
  return { chats: chats.length, messages: messageCount, backupFile };
}

/** 復元完了時に、遅延保存を待たずにDBへ確実に書き出す。 */
export async function flushAccountChatDb(accountId: string): Promise<void> {
  await flushDb(accountId);
}

/** VylineBackup: チャット一覧とメッセージ件数（選択 UI 用） */
export async function listChatsWithCounts(
  accountId: string,
): Promise<Array<{ mid: string; name: string; messageCount: number }>> {
  if (dirty.has(accountId)) {
    const db = await getDb(accountId);
    return Object.keys(db.chats).map((mid) => ({
      mid,
      name: db.chats[mid]?.name ?? mid,
      messageCount: Object.keys(db.messages[mid] ?? {}).length,
    }));
  }
  await ensureChatDbImported(accountId);
  return sqlite
    .query(
      `SELECT c.mid, c.name,
      COUNT(m.message_id) AS messageCount
    FROM chat_records_v2 c LEFT JOIN chat_messages_v2 m
      ON m.account_id = c.account_id AND m.chat_mid = c.mid
    WHERE c.account_id = ? GROUP BY c.mid ORDER BY c.rowid`,
    )
    .all(accountId) as Array<{ mid: string; name: string; messageCount: number }>;
}
