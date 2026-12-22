/**
 * clientManager.content.test.ts — コンテンツ副セッションの protocol_kv 分離の回帰テスト。
 *
 * 副セッション（ANDROIDSECONDARY の2つ目 QR ログイン）がメインと同じ
 * account_id で protocol_kv へ書くと、副ログインがメインの refreshToken /
 * expire を上書きし、メインの自動リフレッシュが副セッションのトークンで
 * 走ってしまう。副セッションの storage は `${accountId}:content`
 * 名前空間でなければならない。
 */
import { afterAll, expect, mock, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = await mkdtemp(join(tmpdir(), "vyline-content-namespace-"));
process.env.VYLINE_DATA_DIR = dataDir;
// ops ループはこのテストでは不要。副ログインの watch はそもそも付かないが、
// メインログイン側の startTalkListeners も止めておく。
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
const protocolStub = {
  loginWithEmail: async () => {
    throw new Error("unused in this test");
  },
  loginWithQR: async (
    _opts: unknown,
    init: { storage: { set: (key: string, value: unknown) => Promise<void> } },
  ) => {
    // protocol スタックがログイン時に protocol_kv へ書く refreshToken / expire を再現する。
    await init.storage.set("refreshToken", "content-refresh-token");
    await init.storage.set("expire", 1890000000);
    const base = fakeBase("content-auth-token");
    return { authToken: "content-auth-token", base };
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
};

mock.module("@vyline/protocol", () => protocolStub);

mock.module("../vyline/profileBridge.js", () => ({
  getVylineProfile: () => ({
    identity: { appVersion: "test", xLineApplication: "test" },
  }),
}));

const { loginWithAuthToken, loginContentWithQRCode, getContentQrState, removeClient } =
  await import("./clientManager.js");
const { ProtocolSqliteStorage } = await import("../storage/protocolSqliteStorage.js");
const { storagePathForAccount, waitForCredentialMutations } = await import(
  "../storage/tokenStore.js"
);
const { closeSqlite } = await import("../storage/sqlite.js");

afterAll(async () => {
  await removeClient("acct-main").catch(() => undefined);
  // プロフィール取得後の保存は removeClient の待機後に積まれることがある
  await waitForCredentialMutations("acct-main");
  mock.restore();
  closeSqlite();
  await rm(dataDir, { recursive: true, force: true });
});

test("content secondary login stores protocol keys under the :content namespace", async () => {
  // 副ログインはメインのログインを要求する。
  await loginWithAuthToken("acct-main", "main-auth-token");
  await loginContentWithQRCode("acct-main", () => undefined);
  expect(getContentQrState("acct-main").ready).toBe(true);

  const legacyPath = storagePathForAccount("acct-main");
  const mainStorage = new ProtocolSqliteStorage("acct-main", legacyPath);
  expect(await mainStorage.get("refreshToken")).toBeUndefined();
  expect(await mainStorage.get("expire")).toBeUndefined();

  const contentStorage = new ProtocolSqliteStorage(
    "acct-main:content",
    `${legacyPath}.content-secondary`,
  );
  expect(await contentStorage.get("refreshToken")).toBe("content-refresh-token");
  expect(await contentStorage.get("expire")).toBe(1890000000);
});
