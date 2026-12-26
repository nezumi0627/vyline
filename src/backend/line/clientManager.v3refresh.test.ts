import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { Client, DesktopProfile } from "@vyline-dev/protocol";

if (process.env.VYLINE_V3_REFRESH_TEST_CHILD !== "1") {
  test("clientManager V3 auto-refresh and token persistence runs in an isolated process", async () => {
    const root = await fs.mkdtemp(join(tmpdir(), "vyline-v3-refresh-test-"));
    try {
      const child = Bun.spawn([process.execPath, "test", fileURLToPath(import.meta.url)], {
        env: {
          ...process.env,
          VYLINE_V3_REFRESH_TEST_CHILD: "1",
          VYLINE_V3_REFRESH_TEST_ROOT: root,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
      expect(`${stdout}\n${stderr}`).toContain("0 fail");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
} else {
  process.env.VYLINE_DATA_DIR = process.env.VYLINE_V3_REFRESH_TEST_ROOT!;
  process.env.VYLINE_OPS_LISTEN = "0";

  const protocol = await import("@vyline-dev/protocol");
  const { InternalError } = await import("@vyline-dev/protocol/stack/base");
  const { MemoryStorage } = await import("@vyline-dev/protocol/stack/storage");
  const { closeSqlite } = await import("../storage/sqlite.js");
  const tokenStore = await import("../storage/tokenStore.js");
  const profileBridge = await import("../vyline/profileBridge.js");
  const clientManager = await import("./clientManager.js");

  const SYNTHETIC_V3_TOKEN =
    "eyJhbGciOiJIUzI1NiJ9.eyJ2ZXIiOjMsInNjcCI6WyJ0YWxrIl0sImlhdCI6MTcwMDAwMDAwMH0.synthetic-v3";
  const SYNTHETIC_ROTATED_TOKEN =
    "eyJhbGciOiJIUzI1NiJ9.eyJ2ZXIiOjMsInNjcCI6WyJ0YWxrIl0sImlhdCI6MTcwMDAwOTk5OX0.synthetic-v3-new";
  const SYNTHETIC_REFRESH_TOKEN =
    "eyJhbGciOiJIUzI1NiJ9.eyJ2ZXIiOjMsInNjcCI6WyJyZWZyZXNoIl19.synthetic-refresh";

  const activeAccountIds = new Set<string>();
  let previousOpsListen: string | undefined;

  const loadTestProfile = async (): Promise<DesktopProfile> => {
    return (await Bun.file(
      new URL("../../../packages/protocol/data/desktop-profile.fallback.json", import.meta.url),
    ).json()) as DesktopProfile;
  };

  const makeReadyClient = (
    device: "ANDROIDSECONDARY" | "IOSIPAD",
    authToken: string,
    storage: InstanceType<typeof MemoryStorage>,
    mid = "u00000000000000000000000000000010",
  ): Client => {
    const base = new protocol.BaseClient({ device, storage });
    base.authToken = authToken;
    base.profile = { mid, displayName: "Test User" } as never;
    spyOn(base.talk, "getProfile").mockResolvedValue({
      mid,
      displayName: "Test User",
    } as never);
    return new protocol.Client(base);
  };

  const flushMicrotasks = async (): Promise<void> => {
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  };

  beforeEach(() => {
    previousOpsListen = process.env.VYLINE_OPS_LISTEN;
    process.env.VYLINE_OPS_LISTEN = "0";
  });

  afterEach(async () => {
    for (const accountId of activeAccountIds) {
      await clientManager.removeClient(accountId);
    }
    activeAccountIds.clear();
    mock.restore();
    if (previousOpsListen === undefined) {
      Reflect.deleteProperty(process.env, "VYLINE_OPS_LISTEN");
    } else {
      process.env.VYLINE_OPS_LISTEN = previousOpsListen;
    }
  });

  afterAll(() => {
    closeSqlite();
  });

  describe("clientManager V3 auto-refresh and token persistence", () => {
    test("persists rotated token immediately on update:authtoken and stops after removeClient", async () => {
      const accountId = "test-v3-immediate-persist";
      activeAccountIds.add(accountId);
      const storage = new MemoryStorage();
      const client = makeReadyClient("ANDROIDSECONDARY", SYNTHETIC_V3_TOKEN, storage);

      spyOn(profileBridge, "getVylineProfile").mockReturnValue(await loadTestProfile());
      spyOn(protocol, "loginWithToken").mockResolvedValue(client);
      const saveToken = spyOn(tokenStore, "saveToken").mockResolvedValue(undefined);
      spyOn(tokenStore, "updateSessionMeta").mockResolvedValue(undefined);

      await clientManager.loginWithAuthToken(accountId, SYNTHETIC_V3_TOKEN, "ANDROIDSECONDARY");
      await flushMicrotasks();
      saveToken.mockClear();

      client.base.authToken = SYNTHETIC_ROTATED_TOKEN;
      client.base.emit("update:authtoken", SYNTHETIC_ROTATED_TOKEN);
      await flushMicrotasks();

      expect(saveToken).toHaveBeenCalledTimes(1);
      expect(saveToken.mock.calls[0]?.[0]).toBe(accountId);
      expect(saveToken.mock.calls[0]?.[1]).toBe(SYNTHETIC_ROTATED_TOKEN);

      saveToken.mockClear();
      await clientManager.removeClient(accountId);
      client.base.emit("update:authtoken", `${SYNTHETIC_ROTATED_TOKEN}-after-remove`);
      await flushMicrotasks();

      expect(saveToken).not.toHaveBeenCalled();
    });

    test("proactively refreshes when expire is within 30 minutes and persists rotated token", async () => {
      const accountId = "test-v3-proactive-refresh";
      activeAccountIds.add(accountId);
      const storage = new MemoryStorage();
      const nowSec = Math.floor(Date.now() / 1000);
      await storage.set("refreshToken", SYNTHETIC_REFRESH_TOKEN);
      await storage.set("expire", nowSec + 10 * 60);

      const client = makeReadyClient("ANDROIDSECONDARY", SYNTHETIC_V3_TOKEN, storage);
      const tryRefreshToken = spyOn(client.base.auth, "tryRefreshToken").mockImplementation(
        async () => {
          client.base.authToken = SYNTHETIC_ROTATED_TOKEN;
          await storage.set("expire", nowSec + 4 * 24 * 3600);
          client.base.emit("update:authtoken", SYNTHETIC_ROTATED_TOKEN);
        },
      );

      spyOn(profileBridge, "getVylineProfile").mockReturnValue(await loadTestProfile());
      spyOn(protocol, "loginWithToken").mockResolvedValue(client);
      const saveToken = spyOn(tokenStore, "saveToken").mockResolvedValue(undefined);
      spyOn(tokenStore, "updateSessionMeta").mockResolvedValue(undefined);

      await clientManager.loginWithAuthToken(accountId, SYNTHETIC_V3_TOKEN, "ANDROIDSECONDARY");
      await flushMicrotasks();

      expect(tryRefreshToken).toHaveBeenCalledTimes(1);
      expect(saveToken.mock.calls.some((call) => call[1] === SYNTHETIC_ROTATED_TOKEN)).toBe(true);
    });

    test("marks session reauthRequired when proactive refresh fails with a session-invalid error", async () => {
      const accountId = "test-v3-proactive-refresh-invalid";
      activeAccountIds.add(accountId);
      const storage = new MemoryStorage();
      const nowSec = Math.floor(Date.now() / 1000);
      await storage.set("refreshToken", SYNTHETIC_REFRESH_TOKEN);
      await storage.set("expire", nowSec + 60);

      const client = makeReadyClient("ANDROIDSECONDARY", SYNTHETIC_V3_TOKEN, storage);
      spyOn(client.base.auth, "tryRefreshToken").mockRejectedValue(
        new InternalError("RequestError", "Request internal failed, refresh", {
          code: "NOT_AUTHORIZED_DEVICE",
          reason: "EXPIRED",
        }),
      );

      spyOn(profileBridge, "getVylineProfile").mockReturnValue(await loadTestProfile());
      spyOn(protocol, "loginWithToken").mockResolvedValue(client);
      spyOn(tokenStore, "saveToken").mockResolvedValue(undefined);
      const updateMeta = spyOn(tokenStore, "updateSessionMeta").mockResolvedValue(undefined);

      await clientManager.loginWithAuthToken(accountId, SYNTHETIC_V3_TOKEN, "ANDROIDSECONDARY");
      await flushMicrotasks();

      expect(clientManager.getClient(accountId)).toBeUndefined();
      expect(
        updateMeta.mock.calls.some(
          (call) => call[0] === accountId && call[1]?.reauthRequired === true,
        ),
      ).toBe(true);
    });

    test("skips proactive refresh when refreshToken is absent or ANDROIDSECONDARY expire is 4 days away", async () => {
      const v1AccountId = "test-v1-no-proactive-refresh";
      const farAccountId = "test-v3-far-expire";
      activeAccountIds.add(v1AccountId);
      activeAccountIds.add(farAccountId);

      const v1Storage = new MemoryStorage();
      const v1Client = makeReadyClient("IOSIPAD", "opaque-v1-token", v1Storage);
      const v1TryRefresh = spyOn(v1Client.base.auth, "tryRefreshToken").mockResolvedValue(
        undefined,
      );

      const farStorage = new MemoryStorage();
      await farStorage.set("refreshToken", SYNTHETIC_REFRESH_TOKEN);
      await farStorage.set("expire", Math.floor(Date.now() / 1000) + 360_000);
      const farClient = makeReadyClient("ANDROIDSECONDARY", SYNTHETIC_V3_TOKEN, farStorage);
      const farTryRefresh = spyOn(farClient.base.auth, "tryRefreshToken").mockResolvedValue(
        undefined,
      );

      spyOn(profileBridge, "getVylineProfile").mockReturnValue(await loadTestProfile());
      spyOn(protocol, "loginWithToken")
        .mockResolvedValueOnce(v1Client)
        .mockResolvedValueOnce(farClient);
      spyOn(tokenStore, "saveToken").mockResolvedValue(undefined);
      spyOn(tokenStore, "updateSessionMeta").mockResolvedValue(undefined);

      await clientManager.loginWithAuthToken(v1AccountId, "opaque-v1-token", "IOSIPAD");
      await clientManager.loginWithAuthToken(farAccountId, SYNTHETIC_V3_TOKEN, "ANDROIDSECONDARY");
      await flushMicrotasks();

      expect(v1TryRefresh).not.toHaveBeenCalled();
      expect(farTryRefresh).not.toHaveBeenCalled();
    });

    test("loginWithToken falls back to loginWithStoredRefreshToken on expired session and disables stale client", async () => {
      const accountId = "test-v3-restore-fallback-success";
      activeAccountIds.add(accountId);
      const expiredError = new InternalError(
        "RequestError",
        "Request internal failed, getProfile",
        {
          code: "NOT_AUTHORIZED_DEVICE",
          reason: "EXPIRED",
        },
      );

      const staleBase = new protocol.BaseClient({
        device: "ANDROIDSECONDARY",
        storage: new MemoryStorage(),
      });
      staleBase.authToken = SYNTHETIC_V3_TOKEN;
      spyOn(staleBase.loginProcess, "ready").mockRejectedValue(expiredError);
      const staleClient = new protocol.Client(staleBase);

      const refreshedStorage = new MemoryStorage();
      await refreshedStorage.set("refreshToken", SYNTHETIC_REFRESH_TOKEN);
      await refreshedStorage.set("expire", Math.floor(Date.now() / 1000) + 4 * 24 * 3600);
      const refreshedClient = makeReadyClient(
        "ANDROIDSECONDARY",
        SYNTHETIC_ROTATED_TOKEN,
        refreshedStorage,
      );

      spyOn(profileBridge, "getVylineProfile").mockReturnValue(await loadTestProfile());
      spyOn(tokenStore, "getToken").mockResolvedValue({
        authToken: SYNTHETIC_V3_TOKEN,
        storageFile: join(process.env.VYLINE_DATA_DIR!, "synthetic-protocol.json"),
        savedAt: new Date().toISOString(),
        deviceMode: "ANDROIDSECONDARY",
      });
      spyOn(tokenStore, "getProtocolTokenState").mockResolvedValue({
        hasRefreshToken: false,
      });
      spyOn(protocol, "loginWithToken").mockResolvedValue(staleClient);
      const refreshLogin = spyOn(protocol, "loginWithStoredRefreshToken").mockResolvedValue(
        refreshedClient,
      );
      spyOn(tokenStore, "saveToken").mockResolvedValue(undefined);
      spyOn(tokenStore, "updateSessionMeta").mockResolvedValue(undefined);

      const restored = await clientManager.loginWithToken(accountId);

      expect(staleBase.disabled).toBe(true);
      expect(refreshLogin).toHaveBeenCalledTimes(1);
      expect(refreshLogin.mock.calls[0]?.[0]).toMatchObject({
        deviceMode: "ANDROIDSECONDARY",
        authToken: SYNTHETIC_V3_TOKEN,
      });
      expect(restored).toBe(refreshedClient);
      expect(clientManager.getClient(accountId)).toBe(refreshedClient);
    });

    test("loginWithToken rethrows original error when refreshToken is not found", async () => {
      const accountId = "test-v1-restore-no-refresh-token";
      activeAccountIds.add(accountId);
      const originalError = new InternalError(
        "RequestError",
        "Request internal failed, getProfile",
        {
          code: "MUST_REFRESH_V3_TOKEN",
          reason: "EXPIRED",
        },
      );

      spyOn(profileBridge, "getVylineProfile").mockReturnValue(await loadTestProfile());
      spyOn(tokenStore, "getToken").mockResolvedValue({
        authToken: "opaque-v1-token",
        storageFile: join(process.env.VYLINE_DATA_DIR!, "synthetic-v1-protocol.json"),
        savedAt: new Date().toISOString(),
        deviceMode: "IOSIPAD",
      });
      spyOn(tokenStore, "getProtocolTokenState").mockResolvedValue({
        hasRefreshToken: false,
      });
      spyOn(protocol, "loginWithToken").mockRejectedValue(originalError);
      spyOn(protocol, "loginWithStoredRefreshToken").mockRejectedValue(
        new InternalError("RefreshError", "refreshToken not found"),
      );

      await expect(clientManager.loginWithToken(accountId)).rejects.toBe(originalError);
    });

    test("QR login failure shows only the message LINE wrote for users", async () => {
      const accountId = "test-qr-login-failure";
      activeAccountIds.add(accountId);
      const { authRouter } = await import("../api/auth.js");
      spyOn(profileBridge, "getVylineProfile").mockReturnValue(await loadTestProfile());

      for (const [data, shown] of [
        [{ code: "INVALID_CONTEXT", alertMessage: "LINE からの理由" }, "LINE からの理由"],
        [{ code: "INVALID_CONTEXT" }, "QRログインに失敗しました。もう一度お試しください。"],
      ] as const) {
        const error = new InternalError("RequestError", "internal detail", data);
        spyOn(protocol, "loginWithQR").mockRejectedValueOnce(error);
        await expect(clientManager.loginWithQRCode(accountId, () => undefined)).rejects.toBe(error);

        const state = await authRouter.request(`/login/qr/${accountId}`);
        expect(await state.json()).toMatchObject({ status: "failed", error: shown });
      }
    });
  });
}
