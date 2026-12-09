import { afterAll, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 同一プロセスで他テストファイルと env を共有するため、終了時に元の値へ戻す
const prevDataDir = process.env.VYLINE_DATA_DIR;
const prevBlockedTimeout = process.env.VYLINE_BLOCKED_RPC_TIMEOUT_MS;
const dataDir = mkdtempSync(join(tmpdir(), "vyline-groups-blocked-"));
process.env.VYLINE_DATA_DIR = dataDir;
// 共有 Promise 側の上限。検証は明示 timeoutMs と相対タイミングで行うため、
// 他ファイルが先に groups.js を読み込んで既定値（8000）になっていても成立する
process.env.VYLINE_BLOCKED_RPC_TIMEOUT_MS = "2000";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// シナリオごとに差し替えるフェイク RPC（テストは直列実行される前提）
let rpcDelayMs = 300;
let rpcCalls = 0;
let rpcResult: string[] = [];
let rpcError: Error | null = null;

const client = {
  base: {
    profile: { mid: `u${"0".repeat(32)}` },
    talk: {
      getBlockedContactIds: async () => {
        rpcCalls += 1;
        await sleep(rpcDelayMs);
        if (rpcError) throw rpcError;
        return rpcResult;
      },
    },
  },
};

const manager = await import("../../line/clientManager.js");
mock.module("../../line/clientManager.js", () => ({ ...manager, getClient: () => client }));
const { getBlockedContactIds, getBlockedContactIdsForSend } = await import("./groups.js");

afterAll(async () => {
  mock.restore();
  const { closeSqlite } = await import("../../storage/sqlite.js");
  closeSqlite();
  rmSync(dataDir, { recursive: true, force: true });
  // biome-ignore lint/performance/noDelete: process.env の未設定への復元は代入では表現できない
  if (prevDataDir === undefined) delete process.env.VYLINE_DATA_DIR;
  else process.env.VYLINE_DATA_DIR = prevDataDir;
  // biome-ignore lint/performance/noDelete: process.env の未設定への復元は代入では表現できない
  if (prevBlockedTimeout === undefined) delete process.env.VYLINE_BLOCKED_RPC_TIMEOUT_MS;
  else process.env.VYLINE_BLOCKED_RPC_TIMEOUT_MS = prevBlockedTimeout;
});

test("send-first: the short wait times out but the late success still populates the cache", async () => {
  rpcDelayMs = 300;
  rpcCalls = 0;
  rpcError = null;
  rpcResult = ["uBlockedA"];
  const accountId = "acct-blocked-send-first";

  const started = Date.now();
  await expect(getBlockedContactIds(accountId, { timeoutMs: 100 })).rejects.toThrow(/timed out/);
  // 呼び出し側の待ちだけが 100ms で打ち切られる（RPC 自体は継続）
  expect(Date.now() - started).toBeLessThan(250);
  expect(rpcCalls).toBe(1);

  // RPC が 300ms で成功した後、その結果がキャッシュに反映されている
  await sleep(300);
  await expect(getBlockedContactIds(accountId)).resolves.toEqual(["uBlockedA"]);
  expect(rpcCalls).toBe(1);
});

test("normal-first: a send caller joining later is limited to its own wait only", async () => {
  rpcDelayMs = 300;
  rpcCalls = 0;
  rpcError = null;
  rpcResult = ["uBlockedB"];
  const accountId = "acct-blocked-normal-first";

  const normal = getBlockedContactIds(accountId);
  await sleep(20);
  const started = Date.now();
  await expect(getBlockedContactIds(accountId, { timeoutMs: 100 })).rejects.toThrow(/timed out/);
  expect(Date.now() - started).toBeLessThan(250);

  // 先行した通常取得は共有 Promise の結果をそのまま受け取る
  await expect(normal).resolves.toEqual(["uBlockedB"]);
  expect(rpcCalls).toBe(1);
  await expect(getBlockedContactIds(accountId)).resolves.toEqual(["uBlockedB"]);
  expect(rpcCalls).toBe(1);
});

test("send wrapper falls back without throwing, and the normal path still throws", async () => {
  rpcDelayMs = 10;
  rpcCalls = 0;
  rpcError = new Error("blocked rpc boom");
  rpcResult = [];
  const accountId = "acct-blocked-failure";

  // 送信専用ラッパーは失敗を飲んで空リストで継続する（#496 の分離）
  await expect(getBlockedContactIdsForSend(accountId, { timeoutMs: 100 })).resolves.toEqual([]);
  // 通常取得は同じ失敗を throw する（差分同期に「空の成功」を渡さない）
  await expect(getBlockedContactIds(accountId)).rejects.toThrow(/blocked rpc boom/);
  rpcError = null;
});
