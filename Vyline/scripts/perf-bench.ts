#!/usr/bin/env bun
/**
 * perf-bench.ts — Vyline ホットパスのマイクロベンチマーク
 *
 * 実 LINE サーバー不要。全てローカルで再現できる処理コストを測る。
 * 使い方: `bun Vyline/scripts/perf-bench.ts` (全件) /
 *   `bun Vyline/scripts/perf-bench.ts sqlite thrift` で指定セクションのみ実行。
 *
 * 注意: chatStore 系は VYLINE_DATA_DIR を一時ディレクトリに向けてから import する
 * (import 順が効くので dynamic import を使う)。
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

type BenchResult = { name: string; ops: number; msTotal: number; nsPerOp: number; note?: string };

const results: BenchResult[] = [];

async function bench(
  name: string,
  iterations: number,
  fn: () => unknown | Promise<unknown>,
  note?: string,
): Promise<void> {
  const run = async () => {
    const r = fn();
    // 同期コールバックは await しない (マイクロタスクコストを混入させない)
    if (r instanceof Promise) await r;
  };
  // warmup 5%
  const warm = Math.max(1, Math.floor(iterations * 0.05));
  for (let i = 0; i < warm; i++) await run();
  const start = performance.now();
  for (let i = 0; i < iterations; i++) await run();
  const msTotal = performance.now() - start;
  results.push({ name, ops: iterations, msTotal, nsPerOp: (msTotal * 1e6) / iterations, note });
}

function printResults(): void {
  console.log("\n== results ==");
  for (const r of results) {
    const perOp =
      r.nsPerOp >= 1e6
        ? `${(r.nsPerOp / 1e6).toFixed(2)} ms/op`
        : r.nsPerOp >= 1e3
          ? `${(r.nsPerOp / 1e3).toFixed(2)} µs/op`
          : `${r.nsPerOp.toFixed(0)} ns/op`;
    console.log(
      `${r.name.padEnd(34)} ${String(r.ops).padStart(7)} ops  ${r.msTotal.toFixed(1).padStart(9)} ms total  ${perOp}${r.note ? `  (${r.note})` : ""}`,
    );
  }
}

const only = process.argv.slice(2);
const wants = (name: string) => only.length === 0 || only.includes(name);

/* ------------------------------------------------------------------ */
/* sqlite: Proxy オーバーヘッド + upsert/read スループット              */
/* ------------------------------------------------------------------ */
async function benchSqlite(): Promise<void> {
  const dataDir = await mkdtemp(join(tmpdir(), "vyline-bench-"));
  process.env.VYLINE_DATA_DIR = dataDir;
  let direct: import("bun:sqlite").Database | undefined;
  let closeShared: (() => void) | undefined;
  try {
    const { Database } = await import("bun:sqlite");
    direct = new Database(join(dataDir, "direct.sqlite"));
    // proxy 側の共有 DB は WAL 強制なので、ジャーナル方式を揃えておく
    direct.exec("PRAGMA journal_mode = WAL");
    direct.exec("CREATE TABLE t (k TEXT PRIMARY KEY, v TEXT)");
    direct.query("INSERT INTO t VALUES (?, ?)").run("a", "b");
    const directSel = direct.query("SELECT v FROM t WHERE k = ?");
    const directDb = direct;

    const sqliteMod = await import("../backend/src/storage/sqlite.js");
    const { sqlite } = sqliteMod;
    closeShared = sqliteMod.closeSqlite;
    // 同内容テーブルを共有 DB 側にも用意
    sqlite.exec("CREATE TABLE IF NOT EXISTS t (k TEXT PRIMARY KEY, v TEXT)");
    sqlite.query("INSERT OR REPLACE INTO t VALUES (?, ?)").run("a", "b");
    const proxySel = sqlite.query("SELECT v FROM t WHERE k = ?");

    const N = 50_000;
    // prepared statement を両側で再利用 → Proxy 経由のプロパティアクセス差だけを測る
    await bench("sqlite.direct.select", N, () => directSel.get("a"), "prepared statement 再利用");
    await bench("sqlite.proxy.select", N, () => proxySel.get("a"), "prepared statement 再利用");
    // fresh-query 同士の差が Proxy の get トラップコスト
    await bench(
      "sqlite.direct.select-fresh-query",
      N,
      () => directDb.query("SELECT v FROM t WHERE k = ?").get("a"),
      "対照: query() を毎回呼ぶ (proxy なし)",
    );
    await bench(
      "sqlite.proxy.select-fresh-query",
      N,
      () => sqlite.query("SELECT v FROM t WHERE k = ?").get("a"),
      "実使用パターン: query() を毎回呼ぶ — direct 版との差が proxy コスト",
    );

    // chatStore upsert スループット
    const chatStore = await import("../backend/src/storage/chatStore.js");
    const accountId = "bench-account";
    const chatMid = `c${"0".repeat(32)}`;
    const mkMessages = (base: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: String(base + i),
        chatMid,
        from: `u${"1".repeat(32)}`,
        to: `u${"2".repeat(32)}`,
        text: `message ${base + i} — 日本語テキストを含む典型的なトーク本文`,
        contentType: "TEXT",
        createdTime: base + i,
        isMyMessage: i % 2 === 0,
        savedAt: new Date().toISOString(),
      }));

    const firstBatch = mkMessages(1_000_000, 500);
    await bench(
      "chatstore.upsert-500-new",
      6,
      async () => {
        // 毎回新しいIDで upsert (書き込みパス)
        const batch = mkMessages(Math.floor(Math.random() * 1e9), 500);
        await chatStore.upsertMessages(accountId, chatMid, batch);
      },
      "500 messages/upsert call",
    );

    // 同一メッセージ再投入: dedupe 比較は効かず rewrite 相当のコストになる (実測で確認済み)
    await bench(
      "chatstore.upsert-500-resubmit-identical",
      6,
      async () => {
        await chatStore.upsertMessages(accountId, chatMid, firstBatch);
      },
      "同一データ再投入 — dedupe hit せず full rewrite 相当",
    );

    await bench(
      "chatstore.getMessages-page50",
      200,
      async () => {
        await chatStore.getMessages(accountId, chatMid, 50);
      },
      "latest page read",
    );
  } finally {
    // Windows は open 中の SQLite ファイルを削除できないため、先に閉じる
    try {
      direct?.close();
    } catch {
      /* ignore */
    }
    try {
      closeShared?.();
    } catch {
      /* ignore */
    }
    await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ------------------------------------------------------------------ */
/* thrift: struct シリアライズ往復                                      */
/* ------------------------------------------------------------------ */
async function benchThrift(): Promise<void> {
  const structMod = await import("../packages/protocol/stack/base/thrift/readwrite/struct.ts");
  const writeMod = await import("../packages/protocol/stack/base/thrift/readwrite/write.ts");
  const readMod = await import("../packages/protocol/stack/base/thrift/readwrite/read.ts");
  const declares = await import("../packages/protocol/stack/base/thrift/readwrite/declares.ts");
  const Protocol = declares.Protocols[4]; // TCompactProtocol

  const message = structMod.Message({
    from: `u${"a".repeat(32)}`,
    to: `c${"b".repeat(32)}`,
    id: "12345678901234567890",
    createdTime: 1733000000000,
    deliveredTime: 0,
    text: "これは典型的なトークメッセージです。https://example.com/path?q=1 を含みます 😀",
    contentType: "NONE" as never,
    contentMetadata: { EMOTICON_STICKER_ID: "123", mid: `u${"c".repeat(32)}` },
    hasContent: false,
    readCount: 3,
  });

  const bytes = writeMod.writeThrift(message, "sendMessage", Protocol);
  console.log(`thrift payload bytes: ${bytes.length}`);

  await bench("thrift.writeThrift(message)", 20_000, () =>
    writeMod.writeThrift(message, "sendMessage", Protocol),
  );
  await bench("thrift.readThrift(message)", 20_000, () => readMod.readThrift(bytes, Protocol));

  // 対照値: fatal TextDecoder 単体のコスト。read.ts 本体の isBinary を呼ぶのではなく、
  // 本体を変更してもこの値は追従しないことに注意 (decoder 自体の下限コストの把握用)
  const bin = Buffer.from("これは典型的なトークメッセージです 😀", "utf8");
  await bench(
    "thrift.fatal-decode-control",
    50_000,
    () => {
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bin);
      } catch {
        /* binary */
      }
    },
    "対照値: TextDecoder 単体 (read.ts の isBinary 本体ではない)",
  );
}

/* ------------------------------------------------------------------ */
/* frontend: mappers / store sort                                       */
/* ------------------------------------------------------------------ */
async function benchFrontend(): Promise<void> {
  const mappers = await import("../apps/desktop/src/lib/mappers.js");
  const N = 2_000;
  const lineMessages = Array.from({ length: N }, (_, i) => ({
    id: String(100 + i),
    from: `u${"a".repeat(32)}`,
    to: `c${"b".repeat(32)}`,
    text: `message ${i} 日本語テキスト`,
    contentType: "TEXT",
    createdTime: 1000 + i,
    isMyMessage: i % 3 === 0,
    contentMetadata: {},
  }));
  await bench("mapper.mapMessage", N, () => {
    mappers.mapMessage(lineMessages[0] as never, `c${"b".repeat(32)}`, "acct");
  });
  await bench(
    "mapper.mapMessage x1000-batch",
    50,
    () => {
      for (const m of lineMessages.slice(0, 1000))
        mappers.mapMessage(m as never, `c${"b".repeat(32)}`, "acct");
    },
    "1 iter = 1000 messages",
  );

  const storeMod = await import("../apps/desktop/src/lib/store.js");
  const chats = Array.from({ length: 300 }, (_, i) => ({
    id: `c${String(i).padStart(32, "0")}`,
    name: `chat ${i}`,
    type: "group",
    kind: "group",
    members: [],
    unread: i % 7,
    pinned: i % 11 === 0,
    lastMessageTime: 1000 + i,
  }));
  const messages = Array.from({ length: 120 * 10 }, (_, i) => ({
    id: String(5000 + i),
    chatId: chats[i % 10]!.id,
    authorId: "peer",
    text: "x",
    createdAt: 2000 + i,
    kind: "text",
    status: "sent",
    messageState: "normal",
  }));
  // "unread" は messages を全走査する側 (高い方) を測る
  await bench(
    "store.sortChats-300chats-unread",
    500,
    () => storeMod.sortChats(chats as never, "unread", messages as never, []),
    "sidebar re-sort (messages 全走査するモード)",
  );
}

/* ------------------------------------------------------------------ */
async function main(): Promise<void> {
  if (wants("sqlite")) await benchSqlite();
  if (wants("thrift")) await benchThrift();
  if (wants("frontend")) await benchFrontend();
  printResults();
}

await main();
