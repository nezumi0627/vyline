import { afterAll, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 同一プロセスで他テストファイルと env を共有するため、終了時に元の値へ戻す
const prevDataDir = process.env.VYLINE_DATA_DIR;
const prevConcurrency = process.env.VYLINE_CONTACT_BATCH_CONCURRENCY;
const prevChunk = process.env.VYLINE_CONTACT_BATCH_CHUNK;
const dataDir = mkdtempSync(join(tmpdir(), "vyline-contacts-batch-"));
process.env.VYLINE_DATA_DIR = dataDir;
process.env.VYLINE_CONTACT_BATCH_CONCURRENCY = "8";
process.env.VYLINE_CONTACT_BATCH_CHUNK = "4";

/** 各 RPC に人工遅延を載せて逐次/並列の差を測れるようにする */
const RPC_DELAY_MS = 40;

// 時計のミリ秒分解能に依存しないよう、イベントの発生順を連番で記録する
let seqCounter = 0;
const nextSeq = (): number => seqCounter++;

type Call = { mids: string[]; startedAt: number; startSeq: number; endSeq: number };
const v3Calls: Call[] = [];

// スイート内でのファイル再実行/並走に耐えるよう、失敗可否は共有フラグではなく入力 mid で決める:
// `uf...` で始まる mid を含む複数件バッチは必ず失敗し、個別フォールバックを強制する
// `dddd` 終端の mid を含むバッチは追加遅延させ、「遅いチャンク」を作れるようにする
const SLOW_SUFFIX = "dddd";
const isFailingBatch = (mids: string[]): boolean =>
  mids.length > 1 && mids.some((mid) => mid.startsWith("uf"));

const fakeResponse = (mid: string) => ({
  targetUserMid: mid,
  targetProfileDetail: {
    profileName: `name-${mid.slice(-4)}`,
    pictureStatus: "",
    profileId: "p",
  },
  friendDetail: undefined,
  type: "USER",
});

const client = {
  fetchUsers: async () => [],
  base: {
    auth: { tryRefreshToken: async () => {} },
    profile: { mid: `u${"0".repeat(32)}` },
    relation: {
      getContactsV3: async (args: { mids: string[] }) => {
        const call: Call = {
          mids: [...args.mids],
          startedAt: Date.now(),
          startSeq: nextSeq(),
          endSeq: 0,
        };
        v3Calls.push(call);
        const slow = args.mids.some((mid) => mid.endsWith(SLOW_SUFFIX));
        await new Promise((resolve) => setTimeout(resolve, slow ? RPC_DELAY_MS * 4 : RPC_DELAY_MS));
        call.endSeq = nextSeq();
        if (isFailingBatch(args.mids)) throw new Error("batch outage");
        return { responses: args.mids.map(fakeResponse) };
      },
    },
    talk: {},
  },
};

const manager = await import("../line/clientManager.js");
mock.module("../line/clientManager.js", () => ({ ...manager, getClient: () => client }));
const { fetchContactsBatch } = await import("./lineService/contacts.js");

afterAll(async () => {
  mock.restore();
  const { closeSqlite } = await import("../storage/sqlite.js");
  closeSqlite();
  rmSync(dataDir, { recursive: true, force: true });
  // biome-ignore lint/performance/noDelete: process.env の未設定への復元は代入では表現できない
  if (prevDataDir === undefined) delete process.env.VYLINE_DATA_DIR;
  else process.env.VYLINE_DATA_DIR = prevDataDir;
  // biome-ignore lint/performance/noDelete: 同上
  if (prevConcurrency === undefined) delete process.env.VYLINE_CONTACT_BATCH_CONCURRENCY;
  else process.env.VYLINE_CONTACT_BATCH_CONCURRENCY = prevConcurrency;
  // biome-ignore lint/performance/noDelete: 同上
  if (prevChunk === undefined) delete process.env.VYLINE_CONTACT_BATCH_CHUNK;
  else process.env.VYLINE_CONTACT_BATCH_CHUNK = prevChunk;
});

// 実行ごとにユニークな mid を使い、テストは自分の mid に相関する RPC だけを検証する
// （ディスクキャッシュの温まりや並走する別実行の記録に左右されない）
function randomMids(count: number, prefix: "u" | "uf"): string[] {
  const rest = 32 - (prefix.length - 1);
  return Array.from({ length: count }, () => {
    const rand = Array.from(crypto.getRandomValues(new Uint8Array(rest)), (b) =>
      (b % 16).toString(16),
    ).join("");
    return `${prefix}${rand.slice(0, rest)}`;
  });
}

function myCalls(mids: string[]): Call[] {
  return v3Calls.filter((c) => c.mids.every((mid) => mids.includes(mid)));
}

/** 並列なら全 RPC が 1 本分の遅延内に開始する（逐次なら始まりが RPC_DELAY_MS ずつずれる） */
function expectConcurrentStarts(calls: Call[]): void {
  const starts = calls.map((c) => c.startedAt);
  expect(Math.max(...starts) - Math.min(...starts)).toBeLessThan(RPC_DELAY_MS);
}

test("fetchContactsBatch resolves chunk RPCs concurrently instead of serially", async () => {
  const mids = randomMids(12, "u");
  const out = await fetchContactsBatch("acct-parallel", mids);

  expect(out.size).toBe(12);
  for (const mid of mids) {
    expect(out.get(mid)?.displayName).toBe(`name-${mid.slice(-4)}`);
  }
  // 12 mids / chunk 4 = 3 本のチャンク RPC（偶然 uf 始まりの mid で落ちたチャンクの個別フォールバックは size 1 なので除外）
  const chunks = myCalls(mids).filter((c) => c.mids.length > 1);
  expect(chunks.length).toBe(3);
  expectConcurrentStarts(chunks);
});

test("chunk failure falls back to individual resolution in parallel", async () => {
  // 並列度の定数はモジュール読み込み時に確定するため、他ファイルの読み込み順で 4 固定になり得る。
  // 既定値 4 の 1 波に収まる 4 件で検証する（読み込み順に依存しない）
  const mids = randomMids(4, "uf");
  const out = await fetchContactsBatch("acct-fallback", mids);

  expect(out.size).toBe(4);
  for (const mid of mids) {
    expect(out.get(mid)?.displayName).toBe(`name-${mid.slice(-4)}`);
  }
  const mine = myCalls(mids);
  const individual = mine.filter((c) => c.mids.length === 1);
  expect(individual.length).toBe(4);
  expectConcurrentStarts(individual);
});

test("individual fallback starts without waiting for a slower chunk to settle", async () => {
  // `dddd` 終端の 1 件を含むチャンクだけ 4 倍遅い。偶然の `dddd` 終端を避けるため全件の末尾を固定する。
  // チャンク分割の仕方に依存しないよう、「個別取得のどれかが最後に終わるバッチ RPC より先に始まる」ことを
  // 連番で検証する（旧実装は個別取得を全チャンク完了まで一切始めなかった）
  const mids = randomMids(8, "uf").map((mid, i) => `${mid.slice(0, -4)}aaaa`);
  mids[4] = `${mids[4]!.slice(0, -4)}${SLOW_SUFFIX}`;
  const out = await fetchContactsBatch("acct-early-fallback", mids);

  expect(out.size).toBe(8);
  const mine = myCalls(mids);
  const batches = mine.filter((c) => c.mids.length > 1);
  expect(batches.length).toBeGreaterThan(1);
  const individual = mine.filter((c) => c.mids.length === 1);
  expect(individual.length).toBe(8);
  const slowestBatchEnd = Math.max(...batches.map((c) => c.endSeq));
  expect(Math.min(...individual.map((c) => c.startSeq))).toBeLessThan(slowestBatchEnd);
});
