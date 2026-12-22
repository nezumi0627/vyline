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
      await writeFile(join(dataDir, ".storage-key"), "{broken", "utf8");
      const mod = await freshModule(dataDir);
      await expect(mod.encryptValue("x")).rejects.toThrow();
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

/**
 * Runs each step in its own process against a fake `secret-tool`, so tool
 * availability can change between "restarts" as it does on a real machine.
 */
describe.skipIf(process.platform !== "linux")("storageKey with an OS keyring", () => {
  const secretTools = {
    working: `#!/bin/sh
case $1 in
  store) cat > "$FAKE_KEYRING/$7" ;;
  lookup) cat "$FAKE_KEYRING/$5" ;;
esac
`,
    /** No Secret Service daemon; exits without reading stdin. */
    broken: "#!/bin/sh\nexit 1\n",
    /** Claims success but stores nothing. */
    lossy: "#!/bin/sh\nexit 0\n",
    missing: undefined,
  };
  type Tool = keyof typeof secretTools;

  let root = "";
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "vyline-storage-key-keyring-"));
    await mkdir(join(root, "keyring"));
    for (const [name, script] of Object.entries(secretTools)) {
      const bin = join(root, name);
      await mkdir(bin);
      for (const command of ["which", "cat"])
        await symlink(Bun.which(command) as string, join(bin, command));
      if (script) await writeFile(join(bin, "secret-tool"), script, { mode: 0o755 });
    }
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  async function run(
    tool: Tool,
    dataDir: string,
    op: "encryptValue" | "decryptValue",
    value: string,
  ): Promise<string> {
    const script = `
      const mod = await import(${JSON.stringify(join(import.meta.dir, "storageKey.ts"))});
      await Bun.write(process.env.RESULT, await mod.${op}(process.env.VALUE));
      process.exit(0);`;
    const result = join(root, "result");
    const { VYLINE_STORAGE_KEY: _unset, ...env } = process.env;
    const child = Bun.spawn([process.execPath, "-e", script], {
      env: {
        ...env,
        PATH: join(root, tool),
        FAKE_KEYRING: join(root, "keyring"),
        VYLINE_DATA_DIR: join(root, dataDir),
        VALUE: value,
        RESULT: result,
      },
      stdout: "ignore",
      stderr: "pipe",
    });
    const stderr = await new Response(child.stderr).text();
    if ((await child.exited) !== 0) throw new Error(stderr);
    return readFile(result, "utf8");
  }

  const keyFiles = async (dataDir: string) => (await readdir(join(root, dataDir))).sort();

  test("an existing key file is reused once a keyring becomes available", async () => {
    const envelope = await run("missing", "data", "encryptValue", "secret");
    expect(await run("working", "data", "decryptValue", envelope)).toBe("secret");
    expect(await keyFiles("data")).toEqual([".storage-key"]);
  });

  test("an unreadable keyring key is an error, not a new key", async () => {
    const envelope = await run("working", "data", "encryptValue", "secret");
    for (const tool of ["missing", "broken"] as const) {
      const attempt = run(tool, "data", "encryptValue", "new");
      await expect(attempt).rejects.toThrow("no new key was created");
    }
    expect(await keyFiles("data")).toEqual([".storage-key.protected"]);
    expect(await run("working", "data", "decryptValue", envelope)).toBe("secret");
  });

  test("two data directories do not share a keyring item", async () => {
    const first = await run("working", "data-1", "encryptValue", "first");
    const second = await run("working", "data-2", "encryptValue", "second");
    expect(await run("working", "data-1", "decryptValue", first)).toBe("first");
    expect(await run("working", "data-2", "decryptValue", second)).toBe("second");
  });

  test.each(["broken", "lossy"] as const)(
    "a %s secret-tool falls back to the key file",
    async (tool) => {
      const envelope = await run(tool, "data", "encryptValue", "secret");
      expect(await keyFiles("data")).toEqual([".storage-key"]);
      expect(await run(tool, "data", "decryptValue", envelope)).toBe("secret");
    },
  );

  test("both keys stay usable when a data directory already has two", async () => {
    const fromFile = await run("missing", "file", "encryptValue", "file");
    // The fixed account name used before names became unique per key.
    await mkdir(join(root, "data"));
    await writeFile(join(root, "keyring", "storage-key-v1"), randomBytes(32).toString("base64"));
    await writeFile(
      join(root, "data", ".storage-key.protected"),
      "keychain:vyline:storage-key-v1\n",
    );
    const fromKeyring = await run("working", "data", "encryptValue", "keyring");
    await writeFile(
      join(root, "data", ".storage-key"),
      await readFile(join(root, "file", ".storage-key")),
    );

    expect(await run("working", "data", "decryptValue", fromFile)).toBe("file");
    expect(await run("working", "data", "decryptValue", fromKeyring)).toBe("keyring");
    // Without the keyring, the key file alone keeps working.
    expect(await run("missing", "data", "decryptValue", fromFile)).toBe("file");
  });
});
