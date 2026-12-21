import { afterAll, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";

const previousDataDir = process.env.VYLINE_DATA_DIR;
const previousEnvKey = process.env.VYLINE_STORAGE_KEY;

async function freshModule(dataDir: string, envKey?: string) {
  process.env.VYLINE_DATA_DIR = dataDir;
  if (envKey === undefined) {
    // biome-ignore lint/performance/noDelete: the env key must be absent, not empty.
    delete process.env.VYLINE_STORAGE_KEY;
  } else {
    process.env.VYLINE_STORAGE_KEY = envKey;
  }
  return import(`./storageKey.ts?storage-key=${crypto.randomUUID()}`);
}

afterAll(async () => {
  if (previousDataDir === undefined) {
    // biome-ignore lint/performance/noDelete: restoring the prior environment.
    delete process.env.VYLINE_DATA_DIR;
  } else process.env.VYLINE_DATA_DIR = previousDataDir;
  if (previousEnvKey === undefined) {
    // biome-ignore lint/performance/noDelete: restoring the prior environment.
    delete process.env.VYLINE_STORAGE_KEY;
  } else process.env.VYLINE_STORAGE_KEY = previousEnvKey;
});

describe("storageKey", () => {
  test("env var key encrypts and decrypts, and tampering is detected", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "vyline-storage-key-env-"));
    try {
      const key = randomBytes(32).toString("base64");
      const mod = await freshModule(dataDir, key);
      expect(mod.getStorageKeyProtection()).toBeUndefined();
      const envelope = await mod.encryptValue("secret-value");
      expect(envelope.startsWith("enc:v1:")).toBe(true);
      expect(envelope).not.toContain("secret-value");
      expect(await mod.decryptValue(envelope)).toBe("secret-value");
      expect(mod.getStorageKeyProtection()).toBe("env");
      expect(mod.isEncryptedValue(envelope)).toBe(true);
      expect(mod.isEncryptedValue("plain")).toBe(false);

      // Flip one base64 character inside the envelope: GCM auth must fail.
      const tampered = `${envelope.slice(0, 12)}${envelope[12] === "A" ? "B" : "A"}${envelope.slice(13)}`;
      await expect(mod.decryptValue(tampered)).rejects.toThrow();
      await expect(mod.decryptValue("not-an-envelope")).rejects.toThrow();
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test("invalid env var key is rejected instead of silently ignored", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "vyline-storage-key-badenv-"));
    try {
      const mod = await freshModule(dataDir, "too-short");
      await expect(mod.encryptValue("x")).rejects.toThrow("VYLINE_STORAGE_KEY");
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test("key file fallback creates a 0600 key and reuses it across imports", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "vyline-storage-key-file-"));
    try {
      if (process.platform !== "win32") await chmod(dataDir, 0o777);
      const first = await freshModule(dataDir);
      // No OS keyring on this machine, so the key-file fallback runs.
      const envelope = await first.encryptValue("file-backed-secret");
      expect(first.getStorageKeyProtection()).toBe("key-file");
      const keyPath = join(dataDir, ".storage-key");
      expect((await stat(keyPath)).mode & 0o777).toBe(0o600);
      expect(await readFile(keyPath, "utf8")).not.toContain("file-backed-secret");

      const second = await freshModule(dataDir);
      expect(await second.decryptValue(envelope)).toBe("file-backed-secret");
      expect(second.getStorageKeyProtection()).toBe("key-file");
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test("corrupt key file fails loudly instead of regenerating", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "vyline-storage-key-corrupt-"));
    try {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(join(dataDir, ".storage-key"), "{broken", "utf8");
      const mod = await freshModule(dataDir);
      await expect(mod.encryptValue("x")).rejects.toThrow();
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
