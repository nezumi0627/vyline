import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";

const accountId = "offline-protocol-kv";
const previousDataDir = process.env.VYLINE_DATA_DIR;
let dataDir: string;
let storagePath: string;
let ProtocolSqliteStorage: typeof import("./protocolSqliteStorage.js")["ProtocolSqliteStorage"];
let closeSqlite: typeof import("./sqlite.js")["closeSqlite"];

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "vyline-protocol-kv-"));
  process.env.VYLINE_DATA_DIR = dataDir;
  storagePath = join(dataDir, `storage-${accountId}.json`);
  await writeFile(
    storagePath,
    JSON.stringify({
      authMarker: "legacy-value",
      e2eeKey: { keyId: 7, privateKey: "offline-secret-fixture" },
    }),
  );
  ({ ProtocolSqliteStorage } = await import("./protocolSqliteStorage.js"));
  ({ closeSqlite } = await import("./sqlite.js"));
});

afterAll(async () => {
  closeSqlite();
  if (previousDataDir === undefined) {
    // biome-ignore lint/performance/noDelete: assigning undefined recreates the data-dir bug as a literal path.
    delete process.env.VYLINE_DATA_DIR;
  } else process.env.VYLINE_DATA_DIR = previousDataDir;
  await rm(dataDir, { recursive: true, force: true });
});

test("imports legacy protocol keys once and stores later keys by account and key", async () => {
  const storage = new ProtocolSqliteStorage(accountId, storagePath);
  expect(await storage.get("authMarker")).toBe("legacy-value");
  expect(await storage.get("e2eeKey")).toEqual({ keyId: 7, privateKey: "offline-secret-fixture" });
  await Promise.all(Array.from({ length: 80 }, (_, index) => storage.set(`key-${index}`, index)));
  await storage.set("authMarker", "updated");
  expect(await storage.get("authMarker")).toBe("updated");
  expect(await readFile(storagePath, "utf8")).toContain("legacy-value");

  const { sqlite } = await import("./sqlite.js");
  expect(
    sqlite.query("SELECT COUNT(*) AS count FROM protocol_kv WHERE account_id=?").get(accountId),
  ).toEqual({ count: 82 });
  // Values are encrypted at rest: the raw row must be an envelope, never the
  // plaintext JSON, while reads still return the plaintext value.
  const rawAuthMarker = sqlite
    .query("SELECT value FROM protocol_kv WHERE account_id=? AND key=?")
    .get(accountId, "authMarker") as { value: string };
  expect(rawAuthMarker.value.startsWith("enc:v1:")).toBe(true);
  expect(rawAuthMarker.value).not.toContain("updated");
  const rawE2eeKey = sqlite
    .query("SELECT value FROM protocol_kv WHERE account_id=? AND key=?")
    .get(accountId, "e2eeKey") as { value: string };
  expect(rawE2eeKey.value).not.toContain("offline-secret-fixture");
});

test("legacy plaintext rows are readable and re-encrypted on first read", async () => {
  const { sqlite } = await import("./sqlite.js");
  const storage = new ProtocolSqliteStorage(accountId, storagePath);
  // Simulate a pre-encryption install: insert a plaintext row directly.
  sqlite
    .query("INSERT INTO protocol_kv(account_id,key,value) VALUES(?,?,?)")
    .run(accountId, "legacy-plain", JSON.stringify({ privateKey: "old-plain-secret" }));
  expect(await storage.get("legacy-plain")).toEqual({ privateKey: "old-plain-secret" });
  const raw = sqlite
    .query("SELECT value FROM protocol_kv WHERE account_id=? AND key=?")
    .get(accountId, "legacy-plain") as { value: string };
  expect(raw.value.startsWith("enc:v1:")).toBe(true);
  expect(raw.value).not.toContain("old-plain-secret");
  expect(await storage.get("legacy-plain")).toEqual({ privateKey: "old-plain-secret" });
});

test("a tampered encrypted row fails closed instead of returning garbage", async () => {
  const { sqlite } = await import("./sqlite.js");
  const storage = new ProtocolSqliteStorage(accountId, storagePath);
  await storage.set("tamper-me", "tamper-value");
  const raw = sqlite
    .query("SELECT value FROM protocol_kv WHERE account_id=? AND key=?")
    .get(accountId, "tamper-me") as { value: string };
  const tampered = `${raw.value.slice(0, 12)}${raw.value[12] === "A" ? "B" : "A"}${raw.value.slice(13)}`;
  sqlite
    .query("UPDATE protocol_kv SET value=? WHERE account_id=? AND key=?")
    .run(tampered, accountId, "tamper-me");
  await expect(storage.get("tamper-me")).rejects.toThrow("could not be decrypted");
});

test("an unreadable group key is kept, and only replaced by a new one", async () => {
  const { sqlite } = await import("./sqlite.js");
  const storage = new ProtocolSqliteStorage(accountId, storagePath);
  const unreadable = `enc:v1:${Buffer.alloc(64).toString("base64")}`;
  const keys = ["e2eeGroupKeys:c1", "e2eeGroupKeys:c1:7", "e2eePublicKeys:peer:u1:7"];
  const rawValue = (key: string) =>
    sqlite
      .query("SELECT value FROM protocol_kv WHERE account_id=? AND key=?")
      .get(accountId, key) as { value: string } | null;
  for (const key of keys) {
    await storage.set(key, "old");
    sqlite
      .query("UPDATE protocol_kv SET value=? WHERE account_id=? AND key=?")
      .run(unreadable, accountId, key);
    expect(await storage.get(key)).toBeUndefined();
  }
  await storage.delete("e2eeGroupKeys:c1");
  await storage.delete("e2eeGroupKeys:c1:7");
  expect(rawValue("e2eeGroupKeys:c1")?.value).toBe(unreadable);
  expect(rawValue("e2eeGroupKeys:c1:7")?.value).toBe(unreadable);

  await storage.set("e2eeGroupKeys:c1:7", "fetched");
  expect(await storage.get("e2eeGroupKeys:c1:7")).toBe("fetched");
  await storage.delete("e2eeGroupKeys:c1:7");
  expect(rawValue("e2eeGroupKeys:c1:7")).toBeNull();
});

test("legacy protocol.json refreshTokenEncrypted imports as refreshToken", async () => {
  const { encryptValue } = await import("./storageKey.js");
  const legacyPath = join(dataDir, "storage-refresh-encrypted.json");
  await writeFile(
    legacyPath,
    JSON.stringify({
      refreshTokenEncrypted: await encryptValue("refresh-from-legacy-file"),
      expire: 123,
    }),
  );
  const storage = new ProtocolSqliteStorage("offline-protocol-refresh", legacyPath);
  expect(await storage.get("refreshToken")).toBe("refresh-from-legacy-file");
  expect(await storage.get("expire")).toBe(123);
  // The envelope itself must never be imported as a protocol key.
  expect(await storage.get("refreshTokenEncrypted")).toBeUndefined();
});

test("clearDirect deletes only that account without a legacy import", async () => {
  const { sqlite } = await import("./sqlite.js");
  const corruptPath = join(dataDir, "storage-clear-direct-corrupt.json");
  await writeFile(corruptPath, "{broken");
  const storage = new ProtocolSqliteStorage("offline-protocol-clear-direct", corruptPath);
  await storage.setDirect("own-key", "own-value");
  const other = new ProtocolSqliteStorage(
    "offline-protocol-clear-direct-other",
    join(dataDir, "other-clear-direct.json"),
  );
  await other.set("own-key", "other-value");
  // clear() would throw on the corrupt legacy file; clearDirect must not,
  // and must not import the legacy file or touch the other account.
  await storage.clearDirect();
  expect(
    sqlite
      .query("SELECT COUNT(*) AS count FROM protocol_kv WHERE account_id=?")
      .get("offline-protocol-clear-direct"),
  ).toEqual({ count: 0 });
  expect(await other.get("own-key")).toBe("other-value");
  expect(await readFile(corruptPath, "utf8")).toBe("{broken");
});

test("delete and clear affect only the selected protocol account", async () => {
  const storage = new ProtocolSqliteStorage(accountId, storagePath);
  await storage.set("remove-me", "x");
  await storage.delete("remove-me");
  expect(await storage.get("remove-me")).toBeUndefined();
  await storage.set("kept", true);
  const other = new ProtocolSqliteStorage("offline-protocol-other", join(dataDir, "other.json"));
  await other.set("kept", false);
  await storage.clear();
  expect(await storage.get("kept")).toBeUndefined();
  expect(await other.get("kept")).toBe(false);
});

test("malformed legacy protocol storage stays recoverable and can be retried", async () => {
  const retryPath = join(dataDir, "storage-offline-protocol-retry.json");
  await writeFile(retryPath, "{broken");
  const storage = new ProtocolSqliteStorage("offline-protocol-retry", retryPath);
  await expect(storage.get("key")).rejects.toThrow();
  expect(await readFile(retryPath, "utf8")).toBe("{broken");
  await writeFile(retryPath, JSON.stringify({ key: "recovered" }));
  expect(await storage.get("key")).toBe("recovered");
});

test("direct read decrypts rows written by set()", async () => {
  const directPath = join(dataDir, "storage-offline-protocol-direct-encrypted.json");
  await writeFile(directPath, JSON.stringify({}));
  const storage = new ProtocolSqliteStorage("offline-protocol-direct-encrypted", directPath);
  await storage.setDirect("plain-key", "plain-value");
  expect(await storage.getDirect("plain-key")).toBe("plain-value");
  // set() stores an enc:v1: envelope; getDirect must decrypt it instead of
  // JSON.parse throwing (which made the token-state fallback report "no
  // refresh token" while protocol_kv held a valid encrypted one).
  await storage.set("refreshToken", "encrypted-refresh-token");
  await storage.set("expire", 1890000000);
  expect(await storage.getDirect("refreshToken")).toBe("encrypted-refresh-token");
  expect(await storage.getDirect("expire")).toBe(1890000000);
  expect(await storage.getDirect("missing")).toBeUndefined();
});

test("direct read/write bypasses a broken legacy import", async () => {
  const brokenPath = join(dataDir, "storage-offline-protocol-direct.json");
  await writeFile(brokenPath, "{broken");
  const storage = new ProtocolSqliteStorage("offline-protocol-direct", brokenPath);
  await storage.setDirect("key", "direct-value");
  expect(await storage.getDirect("key")).toBe("direct-value");
  await expect(storage.get("key")).rejects.toThrow();
  await writeFile(brokenPath, JSON.stringify({ key: "stale-value", other: "recovered" }));
  expect(await storage.get("key")).toBe("direct-value");
  expect(await storage.get("other")).toBe("recovered");
});
