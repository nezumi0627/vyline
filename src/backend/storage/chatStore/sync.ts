/**
 * storage/chatStore/sync.ts — ローカルメッセージキャッシュ: 操作同期カーソル・アウトボックス・バックアップ準備。
 *
 * storage/chatStore.ts から挙動を変えずに切り出したもの。
 */

import {
  deleteOperationInboxBatch,
  readChatMeta,
  readOperationSyncCursor as readStoredOperationSyncCursor,
  readOperationInboxBatches,
  writeChatBoxOrder,
  writeChatSyncState,
  writeOperationSyncCursor as writeStoredOperationSyncCursor,
  insertOperationInboxBatch,
} from "../chatStoreRelational.js";
import { sqlite } from "../sqlite.js";
import {
  decodeOperationBatch,
  encodeOperationBatch,
  operationBatchId,
} from "../operationInboxCodec.js";
import { dirty, ensureChatDbImported, flushDb, getDb, memory, scheduleSave } from "./state.js";

/** @public */
export async function getOperationSyncCursor(accountId: string): Promise<
  | {
      revision: string;
      globalRevision: string;
      individualRevision: string;
    }
  | undefined
> {
  await ensureChatDbImported(accountId);
  return readStoredOperationSyncCursor(accountId);
}

/** @public */
export async function saveOperationSyncCursor(
  accountId: string,
  cursor: { revision: string; globalRevision: string; individualRevision: string },
): Promise<void> {
  await ensureChatDbImported(accountId);
  await flushDb(accountId);
  if (dirty.has(accountId))
    throw new Error("pending message writes could not be committed before sync cursor");
  const meta = readChatMeta(accountId);
  sqlite
    .transaction(() => {
      writeStoredOperationSyncCursor(accountId, cursor);
      writeChatSyncState(
        accountId,
        cursor.revision,
        meta.chatsSyncedAt ?? new Date().toISOString(),
      );
    })
    .immediate();
  const db = memory.get(accountId);
  if (db) db.meta.lastOpRevision = cursor.revision;
}

/** @public */
export async function stageOperationInboxBatch<T>(
  accountId: string,
  startCursor: { revision: string; globalRevision: string; individualRevision: string },
  cursor: { revision: string; globalRevision: string; individualRevision: string },
  operations: readonly T[],
): Promise<string> {
  await ensureChatDbImported(accountId);
  const payload = encodeOperationBatch(operations);
  const batchId = operationBatchId(startCursor, cursor, payload);
  sqlite
    .transaction(() => insertOperationInboxBatch(accountId, batchId, payload, cursor))
    .immediate();
  return batchId;
}

/** @public */
export async function getPendingOperationInboxBatches<T>(accountId: string): Promise<
  Array<{
    batchId: string;
    operations: T[];
    cursor: { revision: string; globalRevision: string; individualRevision: string };
  }>
> {
  await ensureChatDbImported(accountId);
  return readOperationInboxBatches(accountId).map((batch) => ({
    batchId: batch.batchId,
    operations: decodeOperationBatch<T>(batch.payload),
    cursor: batch.cursor,
  }));
}

/** @public */
export async function completeOperationInboxBatch(
  accountId: string,
  batchId: string,
  cursor: { revision: string; globalRevision: string; individualRevision: string },
  events: readonly unknown[] = [],
  sequenceFloor = 0,
): Promise<number[]> {
  await ensureChatDbImported(accountId);
  await flushDb(accountId);
  if (dirty.has(accountId))
    throw new Error("pending message writes could not be committed before inbox acknowledgement");
  const meta = readChatMeta(accountId);
  const sequences: number[] = [];
  sqlite
    .transaction(() => {
      const state = sqlite
        .query("SELECT last_seq AS lastSeq FROM talk_event_outbox_state_v1 WHERE account_id=?")
        .get(accountId) as { lastSeq: number } | null;
      let nextSeq = Math.max(state?.lastSeq ?? 0, sequenceFloor);
      for (const event of events) {
        nextSeq += 1;
        sqlite
          .query(
            "INSERT INTO talk_event_outbox_v1(account_id,seq,payload_json,created_at) VALUES (?,?,?,?)",
          )
          .run(accountId, nextSeq, encodeOperationBatch([event]), new Date().toISOString());
        sequences.push(nextSeq);
      }
      if (events.length > 0) {
        sqlite
          .query(
            `INSERT INTO talk_event_outbox_state_v1(account_id,last_seq) VALUES (?,?)
        ON CONFLICT(account_id) DO UPDATE SET last_seq=excluded.last_seq`,
          )
          .run(accountId, nextSeq);
        sqlite
          .query("DELETE FROM talk_event_outbox_v1 WHERE account_id=? AND seq<=?")
          .run(accountId, Math.max(0, nextSeq - 400));
      }
      writeStoredOperationSyncCursor(accountId, cursor);
      writeChatSyncState(
        accountId,
        cursor.revision,
        meta.chatsSyncedAt ?? new Date().toISOString(),
      );
      deleteOperationInboxBatch(accountId, batchId);
    })
    .immediate();
  const db = memory.get(accountId);
  if (db) db.meta.lastOpRevision = cursor.revision;
  return sequences;
}

export async function getTalkEventOutbox<T>(
  accountId: string,
): Promise<{ events: Array<{ seq: number; event: T }>; seq: number }> {
  await ensureChatDbImported(accountId);
  const rows = sqlite
    .query(
      `SELECT seq,payload_json AS payload FROM talk_event_outbox_v1
    WHERE account_id=? ORDER BY seq`,
    )
    .all(accountId) as Array<{ seq: number; payload: string }>;
  const state = sqlite
    .query("SELECT last_seq AS lastSeq FROM talk_event_outbox_state_v1 WHERE account_id=?")
    .get(accountId) as { lastSeq: number } | null;
  return {
    events: rows.map((row) => ({ seq: row.seq, event: decodeOperationBatch<T>(row.payload)[0]! })),
    seq: state?.lastSeq ?? 0,
  };
}

export async function saveBoxOrder(accountId: string, boxOrder: string[]): Promise<void> {
  if (!dirty.has(accountId)) {
    await ensureChatDbImported(accountId);
    writeChatBoxOrder(accountId, boxOrder);
    const db = memory.get(accountId);
    if (db) db.meta.boxOrder = boxOrder;
    return;
  }
  const db = await getDb(accountId);
  db.meta.boxOrder = boxOrder;
  scheduleSave(accountId, { meta: true });
}

/** Flushes pending writes and guarantees the relational backup source is ready.
 * @public
 */
export async function prepareChatDbBackup(accountId: string): Promise<void> {
  await flushDb(accountId);
  if (dirty.has(accountId)) throw new Error("chat database could not be flushed before backup");
  await ensureChatDbImported(accountId);
  memory.delete(accountId);
}

/** VylineBackup: 復元（マージ書き込み）。新規端末なら空 DB への上書きと同義
 * @public
 */
