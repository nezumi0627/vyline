/**
 * clientManager.accountWipe.test.ts — セッション/アカウント削除時の
 * protocol 資格情報ワイプの配線テスト。
 *
 * - 保存セッションが残っている通常ログアウト（removeClient）では
 *   protocol_kv を残し、次回復元に使えること。
 * - 保存セッションが無くなった後の removeClient では protocol_kv 行が
 *   消えること（セッション削除 → 後のログアウトの経路）。
 */
import { afterAll, expect, mock, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = await mkdtemp(join(tmpdir(), "vyline-account-wipe-"));
process.env.VYLINE_DATA_DIR = dataDir;
process.env.VYLINE_OPS_LISTEN = "0";

type FakeBase = {
  authToken: string;
  profile: { mid: string; displayName: string };
  device: string;
  storage: {
    get: (key: string) => Promise<undefined>;
    set: (key: string, value: unknown) => Promise<void>;
    delete: (key: string) => Promise<void>;
  };
  talk: {
    getProfile: () => Promise<{ mid: string; displayName: string }>;
    sync: () => Promise<{ operationResponse: { operations: never[] } }>;
  };
  auth: { tryRefreshToken: () => Promise<void> };
  on: (event: string, listener: (payload: unknown) => void) => void;
};

function fakeBase(authToken: string): FakeBase {
  return {
    authToken,
    profile: { mid: `u${"0".repeat(32)}`, displayName: "Main" },
    device: "IOSIPAD",
    storage: {
      get: async () => undefined,
      set: async () => undefined,
      delete: async () => undefined,
    },
    talk: {
      getProfile: async () => ({ mid: `u${"0".repeat(32)}`, displayName: "Main" }),
      sync: async () => ({ operationResponse: { operations: [] } }),
    },
    auth: { tryRefreshToken: async () => undefined },
    on: () => undefined,
  };
}

// 推移的 import（callManager → sessionFactory 等）が求める名前も
// すべてスタブする。実モジュールの spread は、factory 内の import が
// モック自身を待ってデッドロックするため使えない。
mock.module("@vyline-dev/protocol", () => ({
  loginWithEmail: async () => {
    throw new Error("unused in this test");
  },
  loginWithQR: async () => {
    throw new Error("unused in this test");
  },
  loginWithToken: async () => {
    const base = fakeBase("main-auth-token");
    return { authToken: "main-auth-token", base };
  },
  loginWithStoredRefreshToken: async () => {
    throw new Error("unused in this test");
  },
  resolveDeviceMode: () => "IOSIPAD",
  kicksOfficialDesktop: () => false,
  patchGroupKeyLookup: () => undefined,
  createVylineUpdater: () => {
    throw new Error("unused in this test");
  },
  detectInstalledDesktop: async () => [],
  ensureValidE2EEIdentity: async () => undefined,
  isPeerKeyChangedError: () => false,
  wrapSession: (client: unknown) => client,
  acceptPeerKeyChange: async () => undefined,
  decryptLetterSealingMessage: async () => {
    throw new Error("unused in this test");
  },
  describeCallRoute: () => ({ kind: "unknown" }),
  encryptLetterSealingMessage: async () => {
    throw new Error("unused in this test");
  },
  ensureGroupKeyById: async () => undefined,
  getPeerKeyChange: async () => null,
  getPeerKeyPin: async () => null,
  groupKeyIdFromMessage: () => undefined,
  importDesktopE2EEKeys: async () => undefined,
  invalidatePeerPubCache: () => undefined,
  loadDesktopE2EEKeyDump: async () => null,
  loadSbcBackupKeyDumps: async () => [],
  mergeDesktopE2EEKeyDumps: () => [],
  pickCallTransportForClient: () => {
    throw new Error("unused in this test");
  },
  prefetchDmPeerKeysForMessages: async () => undefined,
  prepareGroupKeysForMessages: async () => undefined,
  recreateE2EEGroupKey: async () => {
    throw new Error("unused in this test");
  },
  seedSelfPublicKeyCache: async () => undefined,
  vylineDownloadObs: async () => {
    throw new Error("unused in this test");
  },
  LETTER_SEALING_CONTENT_TYPE: { TEXT: 0, LOCATION: 15 },
  PeerKeyChangedError: class PeerKeyChangedError extends Error {},
}));

mock.module("../vyline/profileBridge.js", () => ({
  getVylineProfile: () => ({
    identity: { appVersion: "test", xLineApplication: "test" },
  }),
}));

const { loginWithAuthToken, removeClient } = await import("./clientManager.js");
const { ProtocolSqliteStorage } = await import("../storage/protocolSqliteStorage.js");
const { deleteToken, storagePathForAccount } = await import("../storage/tokenStore.js");
const { closeSqlite } = await import("../storage/sqlite.js");

afterAll(async () => {
  await removeClient("wipe-live").catch(() => undefined);
  await removeClient("wipe-dead").catch(() => undefined);
  mock.restore();
  closeSqlite();
  await rm(dataDir, { recursive: true, force: true });
});

test("removeClient keeps protocol rows while a saved session exists", async () => {
  await loginWithAuthToken("wipe-live", "live-auth");
  const storage = new ProtocolSqliteStorage("wipe-live", storagePathForAccount("wipe-live"));
  await storage.set("refreshToken", "live-refresh");
  await removeClient("wipe-live");
  expect(await storage.get("refreshToken")).toBe("live-refresh");
});

test("removeClient keeps protocol rows while the saved session is unreadable", async () => {
  await loginWithAuthToken("wipe-locked", "locked-auth");
  const storage = new ProtocolSqliteStorage("wipe-locked", storagePathForAccount("wipe-locked"));
  await storage.set("e2eeKeys:1", "locked-key");
  await new Promise((resolve) => setTimeout(resolve, 100));
  await writeFile(
    join(dataDir, "accounts", "wipe-locked", "credentials.json"),
    JSON.stringify({ authTokenEncrypted: "enc:v1:unreadable", storageFile: "", savedAt: "" }),
  );
  await removeClient("wipe-locked");
  expect(await storage.get("e2eeKeys:1")).toBe("locked-key");
});

test("removeClient wipes protocol rows once the saved session is gone", async () => {
  await loginWithAuthToken("wipe-dead", "dead-auth");
  const storage = new ProtocolSqliteStorage("wipe-dead", storagePathForAccount("wipe-dead"));
  await storage.set("refreshToken", "dead-refresh");
  await deleteToken("wipe-dead");
  // ログイン直後のプロフィール enrich（fire-and-forget）が deleteToken の
  // 後に走り、保存を復活させるレースを踏ませるための待ち。
  await new Promise((resolve) => setTimeout(resolve, 100));
  await removeClient("wipe-dead");
  expect(await storage.get("refreshToken")).toBeUndefined();
});
