import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createCipheriv, pbkdf2Sync, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dataDir = await mkdtemp(join(tmpdir(), "vyline-token-store-"));
if (process.platform !== "win32") await chmod(dataDir, 0o777);
process.env.VYLINE_DATA_DIR = dataDir;
const tokenStore = await import(`./tokenStore.ts?test=${crypto.randomUUID()}`);
const { ProtocolSqliteStorage } = await import("./protocolSqliteStorage.js");
const { closeSqlite } = await import("./sqlite.js");
// Windows exercises real DPAPI through several PowerShell processes per account.
const credentialTestTimeout = process.platform === "win32" ? 60_000 : 20_000;

afterAll(async () => {
  closeSqlite();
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
      // authToken is never stored as plaintext, on any platform.
      expect(aRaw).not.toContain("auth-a");
      expect(bRaw).not.toContain("auth-b");
      // Windows protects via DPAPI; elsewhere the storage key encrypts it.
      expect(aRaw).toMatch(/authTokenProtected|authTokenEncrypted/);
      expect(bRaw).toMatch(/authTokenProtected|authTokenEncrypted/);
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
      // The legacy plaintext entry is migrated to encrypted storage on disk.
      const legacyRaw = await readFile(
        join(dataDir, "accounts", "legacy", "credentials.json"),
        "utf8",
      );
      expect(legacyRaw).not.toContain("legacy-token");
      expect(legacyRaw).toMatch(/authTokenProtected|authTokenEncrypted/);
      if (process.platform !== "win32") {
        expect(permissions((await stat(join(dataDir, "accounts", "legacy"))).mode)).toBe(0o700);
        expect(
          permissions((await stat(join(dataDir, "accounts", "legacy", "credentials.json"))).mode),
        ).toBe(0o600);
      }
      // The migrated legacy entry is removed and the now-empty legacy
      // file is deleted, so no plaintext token copy remains on disk.
      expect(existsSync(join(dataDir, "tokens.json"))).toBe(false);
      await tokenStore.deleteToken("legacy");
      expect(await tokenStore.getToken("legacy")).toBeUndefined();
      expect(existsSync(join(dataDir, "tokens.json"))).toBe(false);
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
      await tokenStore.saveRefreshToken("source", "refresh-secret", 1890000000);
      const sourceStorage = new ProtocolSqliteStorage(
        "source",
        tokenStore.storagePathForAccount("source"),
      );
      await sourceStorage.set("channelToken:1", { channelAccessToken: "channel-secret" });
      // Protocol credentials live in protocol_kv; no protocol.json is created.
      expect(existsSync(tokenStore.storagePathForAccount("source"))).toBe(false);

      const bundle = await tokenStore.exportCredentialHandoff("source", "passphrase-123");
      const serialized = JSON.stringify(bundle);
      expect(serialized).not.toContain("primary-secret");
      expect(serialized).not.toContain("refresh-secret");
      expect(serialized).not.toContain("channel-secret");
      if (process.platform !== "win32") {
        expect(permissions((await stat(join(dataDir, "accounts", "source"))).mode)).toBe(0o700);
      }
      await expect(
        tokenStore.importCredentialHandoff(bundle, "wrong-passphrase", "wrong"),
      ).rejects.toThrow();

      await tokenStore.importCredentialHandoff(bundle, "passphrase-123", "restored");
      const restored = await tokenStore.getToken("restored");
      expect(restored?.authToken).toBe("primary-secret");
      expect(restored?.deviceMode).toBe("IOSIPAD");
      const restoredStorage = new ProtocolSqliteStorage(
        "restored",
        tokenStore.storagePathForAccount("restored"),
      );
      expect(await restoredStorage.get("refreshToken")).toBe("refresh-secret");
      expect(await restoredStorage.get("expire")).toBe(1890000000);
      expect(await restoredStorage.get("channelToken:1")).toEqual({
        channelAccessToken: "channel-secret",
      });
      expect(existsSync(tokenStore.storagePathForAccount("restored"))).toBe(false);
      if (process.platform !== "win32") {
        const restoredDir = join(dataDir, "accounts", "restored");
        expect(permissions((await stat(restoredDir)).mode)).toBe(0o700);
        expect(permissions((await stat(join(restoredDir, "credentials.json"))).mode)).toBe(0o600);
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
    "refresh token lives in SQLite and never creates protocol.json",
    async () => {
      const account = "refresh-sqlite";
      await tokenStore.saveToken(account, "auth-token", {});
      await tokenStore.saveRefreshToken(account, "refresh-1", 1890000000);
      expect(await tokenStore.getProtocolTokenState(account)).toEqual({
        hasRefreshToken: true,
        expire: 1890000000,
      });
      const storage = new ProtocolSqliteStorage(account, tokenStore.storagePathForAccount(account));
      expect(await storage.get("refreshToken")).toBe("refresh-1");
      expect(await storage.get("expire")).toBe(1890000000);
      expect(existsSync(tokenStore.storagePathForAccount(account))).toBe(false);

      await tokenStore.saveRefreshToken(account, "refresh-2");
      expect(await tokenStore.getProtocolTokenState(account)).toEqual({
        hasRefreshToken: true,
        expire: 1890000000,
      });
      expect(await storage.get("refreshToken")).toBe("refresh-2");
      expect(existsSync(tokenStore.storagePathForAccount(account))).toBe(false);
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
      expect(await tokenStore.getProtocolTokenState("legacy-restored")).toEqual({
        hasRefreshToken: true,
      });
      // #547: 取り込み先は protocol_kv。平文が protocol.json に残ることはない。
      const restoredStorage = new ProtocolSqliteStorage(
        "legacy-restored",
        tokenStore.storagePathForAccount("legacy-restored"),
      );
      expect(await restoredStorage.get("refreshToken")).toBe("legacy-refresh-secret");
      expect(existsSync(tokenStore.storagePathForAccount("legacy-restored"))).toBe(false);
    },
    credentialTestTimeout,
  );

  test(
    "legacy protocol.json migrates into SQLite on first use and is left untouched",
    async () => {
      const account = "legacy-protocol";
      const protocolPath = tokenStore.storagePathForAccount(account);
      await mkdir(join(dataDir, "accounts", account), { recursive: true });
      const legacy = JSON.stringify({
        refreshToken: "legacy-refresh",
        expire: 1790000000,
        "channelToken:9": { channelAccessToken: "legacy-channel" },
      });
      await writeFile(protocolPath, legacy, "utf8");

      expect(await tokenStore.getProtocolTokenState(account)).toEqual({
        hasRefreshToken: true,
        expire: 1790000000,
      });
      const storage = new ProtocolSqliteStorage(account, protocolPath);
      expect(await storage.get("refreshToken")).toBe("legacy-refresh");
      expect(await storage.get("channelToken:9")).toEqual({
        channelAccessToken: "legacy-channel",
      });
      // Migration is read-only w.r.t. the legacy file: it stays as the
      // recoverable source until a later cleanup removes it.
      expect(await readFile(protocolPath, "utf8")).toBe(legacy);

      // A fresh save overwrites the migrated values; the file is not rewritten.
      await tokenStore.saveRefreshToken(account, "fresh-refresh", 1890000000);
      expect(await storage.get("refreshToken")).toBe("fresh-refresh");
      expect(await readFile(protocolPath, "utf8")).toBe(legacy);
    },
    credentialTestTimeout,
  );

  test(
    "corrupt legacy protocol.json does not block refresh token save or read",
    async () => {
      const account = "corrupt-protocol";
      const protocolPath = tokenStore.storagePathForAccount(account);
      await mkdir(join(dataDir, "accounts", account), { recursive: true });
      await writeFile(protocolPath, "{broken", "utf8");

      await tokenStore.saveRefreshToken(account, "fresh-refresh", 1890000000);
      expect(await tokenStore.getProtocolTokenState(account)).toEqual({
        hasRefreshToken: true,
        expire: 1890000000,
      });
      expect(await readFile(protocolPath, "utf8")).toBe("{broken");

      // Fixing the file later still imports its remaining keys, and the
      // directly written refresh token wins over any stale legacy value.
      await writeFile(
        protocolPath,
        JSON.stringify({ refreshToken: "stale-refresh", recoveredKey: "recovered" }),
        "utf8",
      );
      const storage = new ProtocolSqliteStorage(account, protocolPath);
      expect(await storage.get("refreshToken")).toBe("fresh-refresh");
      expect(await storage.get("recoveredKey")).toBe("recovered");
      expect(await tokenStore.getProtocolTokenState(account)).toEqual({
        hasRefreshToken: true,
        expire: 1890000000,
      });
    },
    credentialTestTimeout,
  );

  test(
    "a foreign legacy protocol file stays the migration source and is not copied",
    async () => {
      const account = "foreign-protocol";
      const foreignPath = join(dataDir, "legacy-protocol.json");
      await writeFile(
        foreignPath,
        JSON.stringify({ refreshToken: "foreign-refresh", expire: 1790000000 }),
        "utf8",
      );
      await mkdir(join(dataDir, "accounts", account), { recursive: true });
      await writeFile(
        join(dataDir, "accounts", account, "credentials.json"),
        JSON.stringify({
          authToken: "foreign-auth",
          storageFile: foreignPath,
          savedAt: "2026-08-29T00:00:00.000Z",
        }),
        "utf8",
      );

      const entry = await tokenStore.getToken(account);
      expect(entry?.authToken).toBe("foreign-auth");
      expect(entry?.storageFile).toBe(foreignPath);
      expect(existsSync(tokenStore.storagePathForAccount(account))).toBe(false);

      // The foreign file is the import source for the pre-refresh check.
      expect(await tokenStore.getProtocolTokenState(account)).toEqual({
        hasRefreshToken: true,
        expire: 1790000000,
      });
      expect(await readFile(foreignPath, "utf8")).toContain("foreign-refresh");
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
      // The legacy entry is gone: either removed from the file or the
      // now-empty file deleted.
      if (existsSync(join(dataDir, "tokens.json"))) {
        expect(JSON.parse(await readFile(join(dataDir, "tokens.json"), "utf8"))).not.toHaveProperty(
          account,
        );
      }
    },
    credentialTestTimeout,
  );

  test(
    "refresh token is stored encrypted and stays usable via protocol storage",
    async () => {
      await tokenStore.saveRefreshToken("refresh-acct", "refresh-plain-secret", 1_900_000_000);
      // #547: protocol.json は作られない。平文は protocol_kv にも残らない。
      expect(existsSync(tokenStore.storagePathForAccount("refresh-acct"))).toBe(false);
      expect(await tokenStore.getProtocolTokenState("refresh-acct")).toEqual({
        hasRefreshToken: true,
        expire: 1_900_000_000,
      });

      // The live protocol storage is synced, so the login flow finds it.
      const { ProtocolSqliteStorage } = await import("./protocolSqliteStorage.js");
      const { closeSqlite, sqlite } = await import("./sqlite.js");
      try {
        const storage = new ProtocolSqliteStorage(
          "refresh-acct",
          tokenStore.storagePathForAccount("refresh-acct"),
        );
        expect(await storage.get("refreshToken")).toBe("refresh-plain-secret");
        expect(await storage.get("expire")).toBe(1_900_000_000);
        // Raw row is the encrypted envelope, never the plaintext secret.
        const raw = sqlite
          .query("SELECT value FROM protocol_kv WHERE account_id=? AND key=?")
          .get("refresh-acct", "refreshToken") as { value: string };
        expect(raw.value).not.toContain("refresh-plain-secret");
        expect(raw.value.startsWith("enc:v1:")).toBe(true);
      } finally {
        closeSqlite();
      }
    },
    credentialTestTimeout,
  );

  test(
    "deleteAccountProtocolData clears protocol rows and legacy files, keeps credentials",
    async () => {
      // A missing account must not throw.
      await tokenStore.deleteAccountProtocolData("wipe-missing");

      const account = "wipe-acct";
      await tokenStore.saveToken(account, "wipe-auth", { displayName: "Wipe" });
      await tokenStore.saveRefreshToken(account, "wipe-refresh", 1890000000);
      const { ProtocolSqliteStorage } = await import("./protocolSqliteStorage.js");
      const storage = new ProtocolSqliteStorage(account, tokenStore.storagePathForAccount(account));
      await storage.set("e2eeKeys:1", { keyId: 1, privateKey: "wipe-secret" });
      const contentStorage = new ProtocolSqliteStorage(
        `${account}:content`,
        tokenStore.storagePathForAccount(account),
      );
      await contentStorage.set("refreshToken", "wipe-content-refresh");
      // Legacy files the wipe must also remove.
      const base = tokenStore.storagePathForAccount(account);
      await writeFile(base, JSON.stringify({ refreshToken: "legacy-refresh" }));
      await writeFile(
        `${base}.content-secondary`,
        JSON.stringify({ refreshToken: "legacy-content" }),
      );
      await writeFile(
        `${base}.ops-cursor.json`,
        JSON.stringify({ version: 1, revision: "9", globalRev: "0", individualRev: "0" }),
      );

      await tokenStore.deleteAccountProtocolData(account);

      expect(await storage.get("refreshToken")).toBeUndefined();
      expect(await storage.get("e2eeKeys:1")).toBeUndefined();
      expect(await contentStorage.get("refreshToken")).toBeUndefined();
      expect(existsSync(base)).toBe(false);
      expect(existsSync(`${base}.content-secondary`)).toBe(false);
      expect(existsSync(`${base}.ops-cursor.json`)).toBe(false);
      // The saved credentials themselves are untouched by the protocol wipe.
      expect((await tokenStore.getToken(account))?.authToken).toBe("wipe-auth");
    },
    credentialTestTimeout,
  );

  test(
    "legacy plaintext protocol.json still reports a refresh token",
    async () => {
      const accountId = "refresh-legacy";
      await mkdir(join(dataDir, "accounts", accountId), { recursive: true });
      const legacy = JSON.stringify({
        refreshToken: "old-plain-refresh",
        expire: 1_800_000_000,
      });
      await writeFile(tokenStore.storagePathForAccount(accountId), legacy, "utf8");
      expect(await tokenStore.getProtocolTokenState(accountId)).toEqual({
        hasRefreshToken: true,
        expire: 1_800_000_000,
      });
      // Saving a fresh token does not rewrite the legacy file (#547: the
      // file stays as the frozen recoverable source); the fresh token
      // lives encrypted in protocol_kv.
      await tokenStore.saveRefreshToken(accountId, "new-refresh-secret");
      expect(await readFile(tokenStore.storagePathForAccount(accountId), "utf8")).toBe(legacy);
      const { ProtocolSqliteStorage } = await import("./protocolSqliteStorage.js");
      const storage = new ProtocolSqliteStorage(
        accountId,
        tokenStore.storagePathForAccount(accountId),
      );
      expect(await storage.get("refreshToken")).toBe("new-refresh-secret");
    },
    credentialTestTimeout,
  );

  test(
    "plaintext credentials.json is migrated to encrypted storage on load",
    async () => {
      const accountId = "plain-migrate";
      await mkdir(join(dataDir, "accounts", accountId), { recursive: true });
      await writeFile(
        join(dataDir, "accounts", accountId, "credentials.json"),
        JSON.stringify({
          authToken: "plain-migrate-token",
          storageFile: "",
          savedAt: "2026-08-29T00:00:00.000Z",
        }),
        "utf8",
      );
      expect((await tokenStore.getToken(accountId))?.authToken).toBe("plain-migrate-token");
      const migratedRaw = await readFile(
        join(dataDir, "accounts", accountId, "credentials.json"),
        "utf8",
      );
      expect(migratedRaw).not.toContain("plain-migrate-token");
      expect(migratedRaw).toMatch(/authTokenProtected|authTokenEncrypted/);
      expect((await tokenStore.getToken(accountId))?.authToken).toBe("plain-migrate-token");
    },
    credentialTestTimeout,
  );

  test("a corrupt encrypted credential does not hide later healthy accounts", async () => {
    const isolatedDir = await mkdtemp(join(tmpdir(), "vyline-token-store-corrupt-enc-"));
    const previousDataDir = process.env.VYLINE_DATA_DIR;
    const previousEnvKey = process.env.VYLINE_STORAGE_KEY;
    try {
      // Encrypt the fixture under an unrelated key so the isolated store
      // cannot decrypt it.
      const otherKey = randomBytes(32).toString("base64");
      process.env.VYLINE_STORAGE_KEY = otherKey;
      const otherKeyModule = await import(`./storageKey.ts?other-key=${crypto.randomUUID()}`);
      const envelope = await otherKeyModule.encryptValue("undecryptable-token");
      // the env key must be absent afterwards.
      delete process.env.VYLINE_STORAGE_KEY;

      await mkdir(join(isolatedDir, "accounts", "aaa-broken-enc"), { recursive: true });
      await writeFile(
        join(isolatedDir, "accounts", "aaa-broken-enc", "credentials.json"),
        JSON.stringify({
          authTokenEncrypted: envelope,
          storageFile: "",
          savedAt: "2026-09-05T00:00:00.000Z",
        }),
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
      const isolatedStore = await import(`./tokenStore.ts?corrupt-enc=${crypto.randomUUID()}`);

      const tokens = await isolatedStore.loadTokens();
      expect(tokens["aaa-broken-enc"]).toBeUndefined();
      expect(tokens["zzz-healthy"]?.authToken).toBe("healthy-token");
    } finally {
      if (previousDataDir == null) Reflect.deleteProperty(process.env, "VYLINE_DATA_DIR");
      else process.env.VYLINE_DATA_DIR = previousDataDir;
      if (previousEnvKey == null) Reflect.deleteProperty(process.env, "VYLINE_STORAGE_KEY");
      else process.env.VYLINE_STORAGE_KEY = previousEnvKey;
      await rm(isolatedDir, { recursive: true, force: true });
    }
  });
});

/** Runs in child processes so PATH can point at a fake `secret-tool`. */
describe.skipIf(process.platform !== "linux")("authToken in a shared OS keyring", () => {
  let root = "";
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "vyline-token-keyring-"));
    await mkdir(join(root, "keyring"));
    await mkdir(join(root, "bin"));
    for (const command of ["which", "cat", "rm"])
      await symlink(Bun.which(command) as string, join(root, "bin", command));
    await writeFile(
      join(root, "bin", "secret-tool"),
      `#!/bin/sh
case $1 in
  store) cat > "$FAKE_KEYRING/$7" ;;
  lookup) cat "$FAKE_KEYRING/$5" ;;
  clear) [ -z "$FAKE_LOCKED" ] && rm "$FAKE_KEYRING/$5" ;;
esac
`,
      { mode: 0o755 },
    );
    await writeFile(
      join(root, "bin", "security"),
      `#!/bin/sh
case $1 in
  add-generic-password) printf %s "$7" > "$FAKE_KEYRING/$3" ;;
  find-generic-password) cat "$FAKE_KEYRING/$3" ;;
  delete-generic-password) [ -z "$FAKE_LOCKED" ] && rm "$FAKE_KEYRING/$3" ;;
esac
`,
      { mode: 0o755 },
    );
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  async function run(
    dir: string,
    expression: string,
    { platform = "linux", locked = false } = {},
  ): Promise<string> {
    const script = `
      Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} });
      const store = await import(${JSON.stringify(join(import.meta.dir, "tokenStore.ts"))});
      const result = await (${expression});
      await Bun.write(process.env.RESULT, String(result));
      process.exit(0);`;
    const result = join(root, "result");
    const child = Bun.spawn([process.execPath, "-e", script], {
      env: {
        ...process.env,
        PATH: join(root, "bin"),
        FAKE_KEYRING: join(root, "keyring"),
        FAKE_LOCKED: locked ? "1" : "",
        VYLINE_DATA_DIR: join(root, dir),
        RESULT: result,
      },
      stdout: "ignore",
      stderr: "pipe",
    });
    const stderr = await new Response(child.stderr).text();
    if ((await child.exited) !== 0) throw new Error(stderr);
    return readFile(result, "utf8");
  }
  const save = (dir: string, token: string) =>
    run(dir, `store.saveToken("main", ${JSON.stringify(token)})`);
  const load = (dir: string) => run(dir, `store.getToken("main").then((t) => t?.authToken)`);

  test("the same accountId in two data directories keeps both tokens", async () => {
    await save("data-1", "token-1");
    await save("data-2", "token-2");
    expect(await load("data-1")).toBe("token-1");
    expect(await load("data-2")).toBe("token-2");

    // Saving again reuses the item instead of leaving one behind per refresh.
    await save("data-1", "token-1b");
    expect(await readdir(join(root, "keyring"))).toHaveLength(2);

    await run("data-1", `store.deleteToken("main")`);
    expect(await load("data-1")).toBe("undefined");
    expect(await load("data-2")).toBe("token-2");
  });

  test.each(["linux", "darwin"])("deleting an account removes its item on %s", async (platform) => {
    const items = () => readdir(join(root, "keyring"));
    const credentials = join(root, "data-1", "accounts", "main", "credentials.json");
    await run("data-1", `store.saveToken("main", "token-1")`, { platform });
    expect(await items()).toHaveLength(1);
    await run("data-1", `store.deleteToken("main")`, { platform });
    expect(await items()).toEqual([]);

    // The keyring may refuse; the saved session must go away regardless.
    await run("data-1", `store.saveToken("main", "token-2")`, { platform });
    expect(await readFile(credentials, "utf8")).toContain("keychain:");
    await run("data-1", `store.deleteToken("main")`, { platform, locked: true });
    expect(await items()).toHaveLength(1);
    expect(existsSync(credentials)).toBe(false);
  });

  test("an item saved under the accountId alone stays readable", async () => {
    await writeFile(join(root, "keyring", "main"), "old-token");
    const accountDir = join(root, "data-1", "accounts", "main");
    await mkdir(accountDir, { recursive: true });
    await writeFile(
      join(accountDir, "credentials.json"),
      JSON.stringify({ authTokenProtected: "keychain:vyline:main", storageFile: "", savedAt: "" }),
    );
    expect(await load("data-1")).toBe("old-token");

    // A new login moves to the new name and leaves the shared item alone.
    await save("data-1", "new-token");
    expect(await load("data-1")).toBe("new-token");
    expect(await readFile(join(root, "keyring", "main"), "utf8")).toBe("old-token");
  });
});
