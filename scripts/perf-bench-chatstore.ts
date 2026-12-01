#!/usr/bin/env bun
/* 1-shot drilldown: what dominates the upsertMessages dedupe path? */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const dataDir = await mkdtemp(join(tmpdir(), "vyline-bench-dd-"));
process.env.VYLINE_DATA_DIR = dataDir;

const chatStore = await import("../Vyline/backend/src/storage/chatStore.js");
const rel = await import("../Vyline/backend/src/storage/chatStoreRelational.js");

const accountId = "bench-account";
const chatMid = "c" + "0".repeat(32);
const mk = (base: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: String(base + i),
    chatMid,
    from: "u" + "1".repeat(32),
    to: "u" + "2".repeat(32),
    text: `message ${base + i} — 日本語テキストを含む典型的なトーク本文`,
    contentType: "TEXT",
    createdTime: base + i,
    isMyMessage: i % 2 === 0,
    savedAt: new Date().toISOString(),
  }));

const batch = mk(5_000_000, 500);
await chatStore.upsertMessages(accountId, chatMid, batch);

// 1) batch read cost
let t = performance.now();
for (let i = 0; i < 10; i++)
  rel.readStoredMessagesByIds(
    accountId,
    chatMid,
    batch.map((m) => m.id),
  );
console.log(`readStoredMessagesByIds(500): ${((performance.now() - t) / 10).toFixed(1)} ms`);

// 2) deep compare cost
const stored = rel.readStoredMessagesByIds(
  accountId,
  chatMid,
  batch.map((m) => m.id),
);
const byId = new Map(stored.map((m) => [m.id, m]));
t = performance.now();
for (let rep = 0; rep < 10; rep++) {
  for (const m of batch) {
    const prev = byId.get(m.id);
    const next = { ...m, savedAt: prev?.savedAt ?? m.savedAt };
    isDeepStrictEqual(prev, next);
  }
}
console.log(`isDeepStrictEqual x500: ${((performance.now() - t) / 10).toFixed(1)} ms`);

// 3) tombstone check per message
const { sqlite } = await import("../Vyline/backend/src/storage/sqlite.js");
t = performance.now();
for (const m of batch) {
  sqlite
    .query(
      "SELECT 1 FROM chat_message_tombstones_v2 WHERE account_id=? AND chat_mid=? AND message_id=?",
    )
    .get(accountId, chatMid, m.id);
}
console.log(`tombstone check x500 (no txn): ${(performance.now() - t).toFixed(1)} ms`);

// 4) full dedupe upsert again for reference
t = performance.now();
await chatStore.upsertMessages(accountId, chatMid, batch);
console.log(`upsertMessages(500 dup): ${(performance.now() - t).toFixed(1)} ms`);

// 5) upsert with trivial change (rewrite path)
const changed = batch.map((m) => ({ ...m, text: m.text + "!" }));
t = performance.now();
await chatStore.upsertMessages(accountId, chatMid, changed);
console.log(`upsertMessages(500 changed): ${(performance.now() - t).toFixed(1)} ms`);

await rm(dataDir, { recursive: true, force: true });
