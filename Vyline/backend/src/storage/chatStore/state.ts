/**
 * storage/chatStore/state.ts — ローカルメッセージキャッシュ: インメモリキャッシュ状態・DB 読み込み・保存。
 *
 * storage/chatStore.ts から挙動を変えずに切り出したもの。
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { MessageSnapshot } from "@vyline/types";
import { accountFile, ensureAccount } from "../accountDirs.js";
import type { StoredMessage } from "../chatStoreTypes.js";
import {
  ensureRelationalChatSchema,
  readChatMeta,
  readStoredChats,
  readStoredMessage,
  readStoredMessages,
  writeChatMeta,
  writeChatBoxOrder,
  writeChatSyncState,
  writeStoredChat,
  writeStoredMessage,
  writeStoredMessages,
} from "../chatStoreRelational.js";
import { migrateOnce, sqlite } from "../sqlite.js";
import { getDataDir } from "../dataDir.js";
import type { ChatDb } from "./types.js";
import { withoutDeletedPreview } from "./preview.js";
import { applyLocalReadWatermark } from "./restore.js";
import { childLogger } from "../../logger.js";

const log = childLogger("chatStore");

// Resolve per call: tests re-point VYLINE_DATA_DIR after module evaluation.
export const dataDir = () => getDataDir();

export const SAVE_DEBOUNCE_MS = Number(process.env.VYLINE_CHATDB_SAVE_MS ?? 400);
export const BOOTSTRAP_TOP_CHATS = Number(process.env.VYLINE_BOOTSTRAP_TOP_CHATS ?? 12);
export const BOOTSTRAP_MSG_LIMIT = Number(process.env.VYLINE_BOOTSTRAP_MSG_LIMIT ?? 40);
/**
 * The in-memory representation is deliberately account-scoped.  Keep the
 * default small: a second account is useful for a quick switch, but keeping
 * every account's complete history resident defeats SQLite's purpose.
 */
export const MAX_CACHED_ACCOUNTS = Math.max(
  1,
  Number.parseInt(process.env.VYLINE_CHAT_CACHE_ACCOUNTS ?? "1", 10) || 1,
);

export const memory = new Map<string, ChatDb>();
export const dirty = new Set<string>();
export const dirtyVersion = new Map<string, number>();
export const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
export const flushInFlight = new Map<string, Promise<void>>();

export type DeferredWrites = {
  full: boolean;
  meta: boolean;
  syncState: boolean;
  boxOrder: boolean;
  chats: Set<string>;
  messages: Map<string, Set<string>>;
};
export const deferredWrites = new Map<string, DeferredWrites>();
export const chatMigrationChecked = new Set<string>();

export function importChatJsonOnce(accountId: string, legacy: ChatDb | null): void {
  ensureRelationalChatSchema();
  migrateOnce(`chatdb-json-v1:${accountId}`, () => {
    if (!legacy) return;
    for (const chat of Object.values(legacy?.chats ?? {})) {
      writeStoredChat(accountId, chat);
    }
    for (const [chatMid, messages] of Object.entries(legacy?.messages ?? {})) {
      applyLocalReadWatermark(messages, legacy?.meta?.localReadUpTo?.[chatMid]?.messageId);
      for (const message of Object.values(messages)) {
        writeStoredMessage(accountId, chatMid, message);
      }
    }
    writeChatMeta(accountId, legacy?.meta ?? {});
  });
}

export const loadInFlight = new Map<string, Promise<ChatDb>>();
export const cacheAccess = new Map<string, number>();
export let cacheAccessSequence = 0;
export function dbPath(accountId: string): string {
  return accountFile(accountId, "chatdb.sqlite");
}
export const legacyDbPath = (accountId: string) => join(dataDir(), `chatdb-${accountId}.json`);

export function emptyDb(): ChatDb {
  return { meta: {}, chats: {}, messages: {} };
}

export function hydrateMessage(
  accountId: string,
  db: ChatDb,
  chatMid: string,
  messageId: string,
): StoredMessage | undefined {
  const cached = db.messages[chatMid]?.[messageId];
  if (cached) return cached;
  const loaded = readStoredMessage(accountId, chatMid, messageId);
  if (loaded) (db.messages[chatMid] ??= {})[messageId] = loaded;
  return loaded;
}

export async function ensureDataDir(): Promise<void> {
  const dir = dataDir();
  if (!existsSync(dir)) {
    await mkdir(dir, { recursive: true });
  }
}

export async function ensureChatDbImported(accountId: string): Promise<void> {
  if (chatMigrationChecked.has(accountId)) return;
  await ensureDataDir();
  ensureRelationalChatSchema();
  const migration = sqlite
    .query("SELECT 1 FROM app_migrations WHERE name = ?")
    .get(`chatdb-json-v1:${accountId}`);
  if (migration) {
    chatMigrationChecked.add(accountId);
    return;
  }
  const registered = ensureAccount(accountId);
  const path = dbPath(accountId);

  const sourcePath = existsSync(path) ? path : legacyDbPath(accountId);
  let parsed: Partial<ChatDb> | null = null;
  if (existsSync(sourcePath)) {
    try {
      parsed = JSON.parse(await readFile(sourcePath, "utf-8")) as Partial<ChatDb>;
    } catch (err) {
      log.error({ accountId, err }, "chat db JSON import failed; source left untouched");
      throw err;
    }
  }
  const initial: ChatDb | null = parsed
    ? {
        meta: parsed.meta ?? {},
        chats: parsed.chats ?? {},
        messages: parsed.messages ?? {},
      }
    : null;
  importChatJsonOnce(accountId, initial);
  chatMigrationChecked.add(accountId);
  // 移行済みの旧 JSON（平文メッセージ）だけを削除する。検証は移行記録の
  // 読み戻し（migrateOnce は記録と書き込みを同一トランザクションで行う）。
  // 移行記録が既にあった場合（旧版で移行済み等）は、JSON が未取り込みの
  // 可能性（旧テーブル経由の移行記録）があるため削除しない。
  // パース失敗時は上段で throw 済みのため、ここには到達しない。
  if (sourcePath === legacyDbPath(accountId) && existsSync(sourcePath)) {
    const recorded = sqlite
      .query("SELECT 1 FROM app_migrations WHERE name = ?")
      .get(`chatdb-json-v1:${accountId}`);
    if (recorded) {
      try {
        await unlink(sourcePath);
      } catch (err) {
        log.warn({ accountId, err }, "migrated legacy chatdb JSON could not be removed");
      }
    } else {
      log.error({ accountId }, "chat db JSON import not recorded; legacy file kept");
    }
  }
  await registered;
}

export async function loadDbFromDisk(accountId: string): Promise<ChatDb> {
  await ensureChatDbImported(accountId);
  const db = emptyDb();
  db.meta = readChatMeta(accountId);
  for (const chat of readStoredChats(accountId)) {
    db.chats[chat.mid] = chat;
  }
  for (const chat of Object.keys(db.chats)) {
    for (const message of readStoredMessages(accountId, chat)) {
      (db.messages[chat] ??= {})[message.id] = message;
    }
  }
  return db;
}

export async function getDb(accountId: string): Promise<ChatDb> {
  const mem = memory.get(accountId);
  if (mem) {
    touchCache(accountId);
    return mem;
  }

  const existingLoad = loadInFlight.get(accountId);
  if (existingLoad) return existingLoad;

  const load = (async () => {
    // Eviction is performed before loading so a newly selected account never
    // temporarily doubles the resident complete-history databases.
    await evictOverflow(accountId);
    const db = await loadDbFromDisk(accountId);
    memory.set(accountId, db);
    touchCache(accountId);
    // Another account may have been loaded while this I/O was in progress.
    // Keep the just-requested account and evict only safe (clean) entries.
    await evictOverflow(accountId);
    return db;
  })();
  loadInFlight.set(accountId, load);
  try {
    return await load;
  } finally {
    if (loadInFlight.get(accountId) === load) loadInFlight.delete(accountId);
  }
}

export function touchCache(accountId: string): void {
  cacheAccess.set(accountId, ++cacheAccessSequence);
}

/**
 * Drop only a fully persisted account cache.  Dirty accounts are flushed
 * first; a failed flush is a hard stop and leaves the object resident so no
 * in-memory-only mutation can be lost.
 */
export async function evictOverflow(keepAccountId?: string): Promise<void> {
  while (memory.size > MAX_CACHED_ACCOUNTS) {
    const candidates = [...memory.keys()]
      .filter((accountId) => accountId !== keepAccountId)
      .sort((left, right) => (cacheAccess.get(left) ?? 0) - (cacheAccess.get(right) ?? 0));
    const accountId = candidates[0];
    if (!accountId) return;

    if (dirty.has(accountId)) await flushDb(accountId);
    if (dirty.has(accountId)) return;
    memory.delete(accountId);
    cacheAccess.delete(accountId);
    log.debug({ accountId }, "evicted clean chat cache");
  }
}

/**
 * Explicit lifecycle hook for logout/account removal integrations.  It is
 * safe to call while a debounce timer exists and never deletes SQLite data.
 */
export async function releaseAccountChatCache(accountId: string): Promise<void> {
  const timer = saveTimers.get(accountId);
  if (timer) {
    clearTimeout(timer);
    saveTimers.delete(accountId);
  }
  if (memory.has(accountId) && dirty.has(accountId)) await flushDb(accountId);
  if (dirty.has(accountId)) {
    throw new Error(`chat cache for ${accountId} is still dirty`);
  }
  memory.delete(accountId);
  cacheAccess.delete(accountId);
}

/** Diagnostic information used by tests and local diagnostics, not message data. */
export function getChatCacheStats(): {
  cachedAccounts: number;
  dirtyAccounts: number;
  maxCachedAccounts: number;
  cachedAccountIds: string[];
} {
  return {
    cachedAccounts: memory.size,
    dirtyAccounts: dirty.size,
    maxCachedAccounts: MAX_CACHED_ACCOUNTS,
    cachedAccountIds: [...memory.keys()],
  };
}

export function snapshotFromStoredMessage(stored: StoredMessage): MessageSnapshot {
  const {
    savedAt: _savedAt,
    history: _history,
    revokedSnapshot: _revokedSnapshot,
    messageState,
    ...snapshot
  } = stored;
  return {
    ...snapshot,
    ...(messageState != null ? { messageState } : {}),
  };
}

export function scheduleSave(
  accountId: string,
  changes?: {
    meta?: boolean;
    syncState?: boolean;
    boxOrder?: boolean;
    chats?: Iterable<string>;
    messages?: Iterable<readonly [string, Iterable<string>]>;
  },
): void {
  dirty.add(accountId);

  let pending = deferredWrites.get(accountId);
  if (!pending) {
    pending = {
      full: false,
      meta: false,
      syncState: false,
      boxOrder: false,
      chats: new Set(),
      messages: new Map(),
    };
    deferredWrites.set(accountId, pending);
  }
  if (!changes) pending.full = true;
  else {
    pending.meta ||= changes.meta === true;
    pending.syncState ||= changes.syncState === true;
    pending.boxOrder ||= changes.boxOrder === true;
    for (const mid of changes.chats ?? []) pending.chats.add(mid);
    for (const [chatMid, messageIds] of changes.messages ?? []) {
      let ids = pending.messages.get(chatMid);
      if (!ids) pending.messages.set(chatMid, (ids = new Set()));
      for (const id of messageIds) ids.add(id);
    }
  }

  dirtyVersion.set(accountId, (dirtyVersion.get(accountId) ?? 0) + 1);
  const prev = saveTimers.get(accountId);
  if (prev) clearTimeout(prev);
  saveTimers.set(
    accountId,
    setTimeout(() => {
      saveTimers.delete(accountId);
      // Background saves are best-effort, but failures remain dirty so an
      // explicit restore/rebuild flush can retry and surface the error.
      void flushDb(accountId).catch(() => undefined);
    }, SAVE_DEBOUNCE_MS),
  );
}

/** 既読情報はサーバ応答の欠落で巻き戻さない。未読を既読へ昇格させるのは明示値だけにする。 */
export async function flushDb(accountId: string): Promise<void> {
  if (!dirty.has(accountId)) return;
  const run = Promise.resolve().then(async () => {
    while (dirty.has(accountId)) {
      const db = memory.get(accountId);
      if (!db) {
        dirty.delete(accountId);
        deferredWrites.delete(accountId);
        return;
      }
      await ensureDataDir();
      ensureRelationalChatSchema();
      const version = dirtyVersion.get(accountId) ?? 0;
      const pending = deferredWrites.get(accountId) ?? {
        full: true,
        meta: true,
        syncState: false,
        boxOrder: false,
        chats: new Set<string>(),
        messages: new Map<string, Set<string>>(),
      };
      dirty.delete(accountId);
      deferredWrites.delete(accountId);
      try {
        sqlite
          .transaction(() => {
            if (pending.full || pending.meta) writeChatMeta(accountId, db.meta);
            else {
              if (pending.boxOrder) writeChatBoxOrder(accountId, db.meta.boxOrder ?? []);
              if (pending.syncState)
                writeChatSyncState(
                  accountId,
                  db.meta.lastOpRevision,
                  db.meta.chatsSyncedAt ?? new Date().toISOString(),
                );
            }
            const chatMids = pending.full ? Object.keys(db.chats) : pending.chats;
            for (const mid of chatMids) {
              const chat = db.chats[mid];
              if (chat) writeStoredChat(accountId, withoutDeletedPreview(accountId, chat));
            }
            const messageEntries = pending.full
              ? Object.entries(db.messages).map(
                  ([mid, messages]) => [mid, Object.keys(messages)] as const,
                )
              : [...pending.messages].map(([mid, ids]) => [mid, [...ids]] as const);
            for (const [chatMid, messageIds] of messageEntries) {
              const messages = db.messages[chatMid];
              const batch = messageIds.flatMap((id) => {
                const message = messages?.[id];
                return message ? [message] : [];
              });
              if (batch.length) writeStoredMessages(accountId, chatMid, batch);
            }
          })
          .immediate();
      } catch (err) {
        dirty.add(accountId);
        deferredWrites.set(accountId, pending);
        log.warn({ accountId, err }, "failed to save chat db");
        throw err;
      }
      if ((dirtyVersion.get(accountId) ?? 0) === version && !dirty.has(accountId)) {
        if (memory.get(accountId) === db) memory.delete(accountId);
      }
    }
  });
  flushInFlight.set(accountId, run);
  try {
    await run;
  } catch (err) {
    // Keep retrying after transient I/O failures; explicit callers still see the failure.
    scheduleSave(accountId);
    throw err;
  } finally {
    if (flushInFlight.get(accountId) === run) flushInFlight.delete(accountId);
  }
}

/** セッション復元直後にディスクをメモリへ載せる */
