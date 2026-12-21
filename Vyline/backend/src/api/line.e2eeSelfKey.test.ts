/**
 * api/line.e2eeSelfKey.test.ts — #541 自己鍵イベントの BFF ルート。
 *
 * GET /line/:accountId/e2ee/self-key と POST .../recheck は未ログイン時に
 * 401 を返す。ログイン時の照合ロジックは service 側のテストで扱う
 * （clientManager にテスト用のクライアント注入口が無いため）。
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";

let dataDir: string;
let router: typeof import("./line.js").lineRouter;

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "vyline-e2ee-self-key-"));
  process.env.VYLINE_DATA_DIR = dataDir;
  process.env.VYLINE_STORAGE_DIR = join(dataDir, "storage");
  ({ lineRouter: router } = await import("./line.js"));
});

afterAll(async () => {
  const { closeSqlite } = await import("../storage/sqlite.js");
  closeSqlite();
  await rm(dataDir, { recursive: true, force: true });
});

test("GET /line/:accountId/e2ee/self-key は未ログイン時に 401", async () => {
  const response = await router.request("/offline-self-key/e2ee/self-key");
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ ok: false, error: "not logged in" });
});

test("POST /line/:accountId/e2ee/self-key/recheck は未ログイン時に 401", async () => {
  const response = await router.request("/offline-self-key/e2ee/self-key/recheck", {
    method: "POST",
  });
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ ok: false, error: "not logged in" });
});
