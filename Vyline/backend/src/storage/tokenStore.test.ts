import { afterAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createCipheriv, pbkdf2Sync, randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dataDir = await mkdtemp(join(tmpdir(), "vyline-token-store-"));
if (process.platform !== "win32") await chmod(dataDir, 0o777);
process.env.VYLINE_DATA_DIR = dataDir;
const tokenStore = await import(`./tokenStore.ts?test=${crypto.randomUUID()}`);
// Windows exercises real DPAPI through several PowerShell processes per account.
const credentialTestTimeout = process.platform === "win32" ? 60_000 : 20_000;

afterAll(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe("tokenStore account isolation and handoff", () => {
  const permissions = (mode: number) => mode & 0o777;

  test(
    "stores credentials per account and migrates legacy entries",
    async () => {
      await tokenStore.saveToken("account-a", "auth-a", { displayName: "A" });
      await tokenStore.saveToken("account-b", "auth-b", { displayName: "B" });

      const aRaw = await readFile(
        join(dataDir, "accounts", "account-a", "credentials.json"),
        "utf8",
      );
      const bRaw = await readFile(
        join(dataDir, "accounts", "account-b", "credentials.json"),
        "utf8",
      );
      if (process.platform === "win32") {
        expect(aRaw).not.toContain("auth-a");
        expect(bRaw).not.toContain("auth-b");
      }
      expect((await tokenStore.getToken("account-a"))?.authToken).toBe("auth-a");
      expect((await tokenStore.getToken("account-b"))?.authToken).toBe("auth-b");
      if (process.platform !== "win32") {
        expect(permissions((await stat(dataDir)).mode)).toBe(0o700);
        expect(permissions((await stat(join(dataDir, "accounts"))).mode)).toBe(0o700);
        expect(permissions((await stat(join(dataDir, "accounts", "account-a"))).mode)).toBe(0o700);
        expect(
          permissions(
            (await stat(join(dataDir, "accounts", "account-a", "credentials.json"))).mode,
          ),
        ).toBe(0o600);
      }

      await writeFile(
        join(dataDir, "tokens.json"),
        JSON.stringify({
          legacy: {
            authToken: "legacy-token",
            storageFile: "",
            savedAt: "2026-08-29T00:00:00.000Z",
          },
        }),
        "utf8",
      );
      expect((await tokenStore.getToken("legacy"))?.authToken).toBe("legacy-token");
      expect(
        await readFile(join(dataDir, "accounts", "legacy", "credentials.json"), "utf8"),
      ).toContain("legacy-token");
      if (process.platform !== "win32") {
        expect(permissions((await stat(join(dataDir, "tokens.json"))).mode)).toBe(0o600);
        expect(permissions((await stat(join(dataDir, "accounts", "legacy"))).mode)).toBe(0o700);
        expect(
          permissions((await stat(join(dataDir, "accounts", "legacy", "credentials.json"))).mode),
        ).toBe(0o600);
      }
      await tokenStore.deleteToken("legacy");
      expect(await tokenStore.getToken("legacy")).toBeUndefined();
      expect(JSON.parse(await readFile(join(dataDir, "tokens.json"), "utf8"))).not.toHaveProperty(
        "legacy",
      );
    },
    credentialTestTimeout,
  );

  test(
    "account deletion wins over an in-flight credential save or metadata update",
    async () => {
      const saveAccount = "delete-during-save";
      await Promise.all([
        tokenStore.saveToken(saveAccount, "stale-token", { displayName: "stale" }),
        tokenStore.deleteToken(saveAccount),
      ]);
      expect(await tokenStore.getToken(saveAccount)).toBeUndefined();

      const updateAccount = "delete-during-update";
      await tokenStore.saveToken(updateAccount, "token-before-update", { displayName: "before" });
      await Promise.all([
        tokenStore.updateSessionMeta(updateAccount, { displayName: "stale-after-delete" }),
        tokenStore.deleteToken(updateAccount),
      ]);
      expect(await tokenStore.getToken(updateAccount)).toBeUndefined();
    },
    credentialTestTimeout,
  );

  test(
    "encrypted handoff round-trips without exposing raw credentials",
    async () => {
      await tokenStore.saveToken("source", "primary-secret", { deviceMode: "IOSIPAD" });
      const protocolPath = tokenStore.storagePathForAccount("source");
      await mkdir(join(dataDir, "accounts", "source"), { recursive: true });
      await writeFile(
        protocolPath,
        JSON.stringify({
          refreshToken: "refresh-secret",
          "channelToken:1": { channelAccessToken: "channel-secret" },
        }),
        "utf8",
      );
      if (process.platform !== "win32") {
        await chmod(join(dataDir, "accounts", "source"), 0o777);
        await chmod(protocolPath, 0o644);
      }

      const bundle = await tokenStore.exportCredentialHandoff("source", "passphrase-123");
      const serialized = JSON.stringify(bundle);
      expect(serialized).not.toContain("primary-secret");
      expect(serialized).not.toContain("refresh-secret");
      expect(serialized).not.toContain("channel-secret");
      if (process.platform !== "win32") {
        expect(permissions((await stat(join(dataDir, "accounts", "source"))).mode)).toBe(0o700);
        expect(permissions((await stat(protocolPath)).mode)).toBe(0o600);
      }
      await expect(
        tokenStore.importCredentialHandoff(bundle, "wrong-passphrase", "wrong"),
      ).rejects.toThrow();

      await tokenStore.importCredentialHandoff(bundle, "passphrase-123", "restored");
      const restored = await tokenStore.getToken("restored");
      expect(restored?.authToken).toBe("primary-secret");
      expect(restored?.deviceMode).toBe("IOSIPAD");
      const restoredProtocol = await readFile(tokenStore.storagePathForAccount("restored"), "utf8");
      expect(restoredProtocol).toContain("refresh-secret");
      expect(restoredProtocol).toContain("channel-secret");
      if (process.platform !== "win32") {
        const restoredDir = join(dataDir, "accounts", "restored");
        expect(permissions((await stat(restoredDir)).mode)).toBe(0o700);
        expect(permissions((await stat(join(restoredDir, "credentials.json"))).mode)).toBe(0o600);
        expect(permissions((await stat(tokenStore.storagePathForAccount("restored"))).mode)).toBe(
          0o600,
        );
      }
    },
    credentialTestTimeout,
  );

  test(
    "handoff export requires a 12+ character passphrase with 2+ character classes (L4)",
    async () => {
      await tokenStore.saveToken("handoff-strength", "strength-secret");
      await expect(
        tokenStore.exportCredentialHandoff("handoff-strength", "short123"),
      ).rejects.toThrow("12文字以上");
      await expect(
        tokenStore.exportCredentialHandoff("handoff-strength", "abcdefghijkl"),
      ).rejects.toThrow("2種類以上");
      const bundle = await tokenStore.exportCredentialHandoff("handoff-strength", "abcdefgh1234");
      expect(bundle.schema).toBe("vyline-credential-handoff");
      await tokenStore.importCredentialHandoff(bundle, "abcdefgh1234", "handoff-restored");
      expect((await tokenStore.getToken("handoff-restored"))?.authToken).toBe("strength-secret");
    },
    credentialTestTimeout,
  );

  test(
    "handoff import still reads bundles created with a pre-change 8-character passphrase (L4 back-compat)",
    async () => {
      // 旧ルール（8 文字のみ要求）で作られたバンドルを当時の暗号化手順で再現する。
      const payload = JSON.stringify({
        authToken: "legacy-handoff-secret",
        meta: { deviceMode: "IOSIPAD" },
        protocol: { refreshToken: "legacy-refresh-secret" },
      });
      const salt = randomBytes(16);
      const iv = randomBytes(12);
      const cipher = createCipheriv(
        "aes-256-gcm",
        pbkdf2Sync("oldpass1", salt, 210_000, 32, "sha256"),
        iv,
      );
      const ciphertext = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);
      const legacyBundle = {
        schema: "vyline-credential-handoff",
        version: 1,
        accountId: "legacy-handoff",
        createdAt: new Date().toISOString(),
        salt: salt.toString("base64"),
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        ciphertext: ciphertext.toString("base64"),
      } as const;
      await tokenStore.importCredentialHandoff(legacyBundle, "oldpass1", "legacy-restored");
      expect((await tokenStore.getToken("legacy-restored"))?.authToken).toBe(
        "legacy-handoff-secret",
      );
      const restoredProtocol = await readFile(
        tokenStore.storagePathForAccount("legacy-restored"),
        "utf8",
      );
      expect(restoredProtocol).toContain("legacy-refresh-secret");
    },
    credentialTestTimeout,
  );

  test(
    "legacy migration racing deletion cannot erase a subsequent fresh login",
    async () => {
      const account = "legacy-login-race";
      await writeFile(
        join(dataDir, "tokens.json"),
        JSON.stringify({
          [account]: {
            authToken: "legacy-old",
            storageFile: "",
            savedAt: "2026-08-29T00:00:00.000Z",
          },
        }),
      );
      const migration = tokenStore.loadTokens();
      const deletion = tokenStore.deleteToken(account);
      const newLogin = tokenStore.saveToken(account, "fresh-login");
      await Promise.all([migration, deletion, newLogin]);
      expect((await tokenStore.getToken(account))?.authToken).toBe("fresh-login");
      expect(JSON.parse(await readFile(join(dataDir, "tokens.json"), "utf8"))).not.toHaveProperty(
        account,
      );
    },
    credentialTestTimeout,
  );

  test("a corrupt credential file does not hide later healthy accounts", async () => {
    const isolatedDir = await mkdtemp(join(tmpdir(), "vyline-token-store-corrupt-"));
    const previousDataDir = process.env.VYLINE_DATA_DIR;
    try {
      await mkdir(join(isolatedDir, "accounts", "aaa-broken"), { recursive: true });
      await writeFile(
        join(isolatedDir, "accounts", "aaa-broken", "credentials.json"),
        "{broken",
        "utf8",
      );
      await mkdir(join(isolatedDir, "accounts", "zzz-healthy"), { recursive: true });
      await writeFile(
        join(isolatedDir, "accounts", "zzz-healthy", "credentials.json"),
        JSON.stringify({
          authToken: "healthy-token",
          storageFile: "",
          savedAt: "2026-09-05T00:00:00.000Z",
        }),
        "utf8",
      );
      process.env.VYLINE_DATA_DIR = isolatedDir;
      const isolatedStore = await import(`./tokenStore.ts?corrupt=${crypto.randomUUID()}`);

      expect((await isolatedStore.loadTokens())["zzz-healthy"]?.authToken).toBe("healthy-token");
    } finally {
      if (previousDataDir == null) Reflect.deleteProperty(process.env, "VYLINE_DATA_DIR");
      else process.env.VYLINE_DATA_DIR = previousDataDir;
      await rm(isolatedDir, { recursive: true, force: true });
    }
  });
});
