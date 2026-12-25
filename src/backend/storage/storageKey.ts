/**
 * storageKey.ts
 *
 * Backend-wide storage encryption key (SEK) for secrets at rest.
 *
 * Secrets that used to be stored as plaintext — E2EE private/group keys in
 * `protocol_kv`, `refreshToken` in `protocol.json`, `authToken` on
 * non-Windows — are now encrypted with AES-256-GCM under a single random
 * 32-byte key. Without 1, an existing key (2 or 3) is always reused; a new
 * one is only created when neither exists. The key itself is protected in this order:
 *
 * 1. `VYLINE_STORAGE_KEY` env var (base64, 32 bytes). For Docker /
 *    headless deployments: set it once and keep it stable. Losing it
 *    orphans every encrypted value (re-login is required).
 * 2. OS secure storage (Windows DPAPI / macOS Keychain / Linux Secret
 *    Service) via `secureStore.ts`. The protected blob/handle is kept in
 *    `<dataDir>/.storage-key.protected` (0600).
 * 3. A key file `<dataDir>/.storage-key` (0600) holding the raw key.
 *    This is the fallback when no OS keyring works at creation (e.g. Docker).
 *    It is only file-permission protection, so a loud warning is logged
 *    once per process and the operator is told how to move the key to
 *    `VYLINE_STORAGE_KEY` instead.
 *
 * If both 2 and 3 exist, new values use the first readable key and
 * decryption tries every readable one.
 *
 * The key is resolved once per process and cached in memory. It is never
 * logged and never leaves this module except as a Buffer to the encrypt /
 * decrypt helpers below.
 *
 * Value envelope: `enc:v1:<base64(iv[12] || ciphertext || tag[16])>`,
 * AES-256-GCM with a fresh random IV per value.
 */

import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { childLogger } from "../logger.js";
import { getDataDir } from "./dataDir.js";
import { isOsSecureStorageAvailable, protectSecret, unprotectSecret } from "./secureStore.js";

const log = childLogger("storageKey");

export const STORAGE_VALUE_PREFIX = "enc:v1:";
const ENV_KEY_NAME = "VYLINE_STORAGE_KEY";
const KEY_FILE_NAME = ".storage-key";
const PROTECTED_KEY_FILE_NAME = ".storage-key.protected";
const PRIVATE_FILE_MODE = 0o600;
const KEYRING_SERVICE = "vyline";
const KEYRING_ACCOUNT_PREFIX = "storage-key-v1";

/** The first key encrypts; all of them are tried for decryption. */
type StorageKeys = [Buffer, ...Buffer[]];

let cachedKeys: Promise<StorageKeys> | undefined;
let keyFileWarningLogged = false;

export type StorageKeyProtection = "env" | "os-keyring" | "key-file";

/** Which protection backs the current storage key (for logs / status). */
let currentProtection: StorageKeyProtection | undefined;

export function getStorageKeyProtection(): StorageKeyProtection | undefined {
  return currentProtection;
}

function keyFilePath(): string {
  return join(getDataDir(), KEY_FILE_NAME);
}

function protectedKeyFilePath(): string {
  return join(getDataDir(), PROTECTED_KEY_FILE_NAME);
}

function parseEnvKey(raw: string): Buffer {
  const key = Buffer.from(raw.trim(), "base64");
  if (key.length !== 32)
    throw new Error(
      `${ENV_KEY_NAME} must be a base64-encoded 32-byte key (got ${key.length} bytes)`,
    );
  return key;
}

function parseKeyFile(raw: string): Buffer {
  let parsed: { v?: number; key?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch {
    // The parser's message can quote the file contents, i.e. the key.
    throw new Error("storage key file is not valid JSON");
  }
  if (parsed?.v !== 1 || typeof parsed.key !== "string")
    throw new Error("storage key file has an unsupported format");
  const key = Buffer.from(parsed.key, "base64");
  if (key.length !== 32) throw new Error("storage key file does not contain a 32-byte key");
  return key;
}

async function writePrivateFile(path: string, contents: string): Promise<void> {
  await mkdir(getDataDir(), { recursive: true, mode: 0o700 });
  await writeFile(path, contents, { mode: PRIVATE_FILE_MODE });
  if (process.platform !== "win32") await chmod(path, PRIVATE_FILE_MODE);
}

async function readProtectedKey(path: string): Promise<Buffer> {
  const handle = (await readFile(path, "utf8")).trim();
  if (!handle) throw new Error("protected storage key file is empty");
  const key = Buffer.from(await unprotectSecret(handle), "base64");
  if (key.length !== 32) throw new Error("protected storage key has the wrong length");
  return key;
}

/** Read every existing key. Throws when keys exist but none is readable. */
async function readExistingKeys(): Promise<StorageKeys | undefined> {
  const keys: Buffer[] = [];
  const errors: string[] = [];
  const sources = [
    { path: protectedKeyFilePath(), protection: "os-keyring", read: readProtectedKey },
    {
      path: keyFilePath(),
      protection: "key-file",
      read: async (path: string) => parseKeyFile(await readFile(path, "utf8")),
    },
  ] as const;
  for (const { path, protection, read } of sources) {
    if (!existsSync(path)) continue;
    try {
      keys.push(await read(path));
      if (keys.length === 1) currentProtection = protection;
    } catch (err) {
      errors.push(`${path}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const [first, ...rest] = keys;
  if (first) {
    if (errors.length > 0)
      log.warn(
        `an existing storage key could not be read; values encrypted with it stay unreadable until it is readable at startup: ${errors.join("; ")}`,
      );
    return [first, ...rest];
  }
  // Never silently regenerate: that would orphan every encrypted value.
  if (errors.length > 0)
    throw new Error(
      `could not read the existing storage key; no new key was created. Make it readable again (e.g. unlock or restore the OS keyring) and retry. Only if the key is lost for good, delete the file below to start over: everything encrypted with it, including E2EE keys, becomes unreadable and re-login is required. ${errors.join("; ")}`,
    );
  return undefined;
}

/** Store a new key in the OS keyring. Returns false when it did not work. */
async function storeKeyInOsKeyring(key: Buffer): Promise<boolean> {
  if (!(await isOsSecureStorageAvailable())) return false;
  const encoded = key.toString("base64");
  let handle: string;
  try {
    handle = await protectSecret(encoded, {
      service: KEYRING_SERVICE,
      // Unique per key: a second data directory must not overwrite this item.
      account: `${KEYRING_ACCOUNT_PREFIX}-${randomUUID()}`,
    });
    if ((await unprotectSecret(handle)) !== encoded) throw new Error("read-back mismatch");
  } catch (err) {
    // DPAPI is always present on Windows; do not downgrade to a plain file.
    if (process.platform === "win32") throw err;
    // Do not log err: on macOS its message contains the key (argv).
    return false;
  }
  await writePrivateFile(protectedKeyFilePath(), `${handle}\n`);
  return true;
}

async function createKey(): Promise<Buffer> {
  const key = randomBytes(32);
  if (await storeKeyInOsKeyring(key)) {
    currentProtection = "os-keyring";
  } else {
    await writePrivateFile(keyFilePath(), JSON.stringify({ v: 1, key: key.toString("base64") }));
    currentProtection = "key-file";
  }
  return key;
}

function warnKeyFileFallback(): void {
  if (keyFileWarningLogged) return;
  keyFileWarningLogged = true;
  log.warn(
    `storage encryption key is kept in ${keyFilePath()} (file permissions only). To keep it elsewhere, set ${ENV_KEY_NAME} to the "key" value in that file, then delete the file. Anyone who can read that file can decrypt the stored keys and tokens.`,
  );
}

async function resolveStorageKeys(): Promise<StorageKeys> {
  const envKey = process.env[ENV_KEY_NAME];
  if (envKey) {
    const key = parseEnvKey(envKey);
    currentProtection = "env";
    return [key];
  }
  const keys: StorageKeys = (await readExistingKeys()) ?? [await createKey()];
  if (currentProtection === "key-file") warnKeyFileFallback();
  return keys;
}

/** Resolve (and cache) the storage encryption keys. */
function getStorageKeys(): Promise<StorageKeys> {
  cachedKeys ??= resolveStorageKeys().catch((err) => {
    cachedKeys = undefined;
    throw err;
  });
  return cachedKeys;
}

/** Encrypt a UTF-8 string into an `enc:v1:` envelope. */
export async function encryptValue(plaintext: string): Promise<string> {
  const [key] = await getStorageKeys();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${STORAGE_VALUE_PREFIX}${Buffer.concat([iv, ciphertext, tag]).toString("base64")}`;
}

/** Decrypt an `enc:v1:` envelope. Throws on tampering or a wrong key. */
export async function decryptValue(envelope: string): Promise<string> {
  if (!isEncryptedValue(envelope)) throw new Error("value is not an encrypted storage value");
  const keys = await getStorageKeys();
  const raw = Buffer.from(envelope.slice(STORAGE_VALUE_PREFIX.length), "base64");
  if (raw.length < 12 + 16) throw new Error("encrypted storage value is too short");
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(raw.length - 16);
  const ciphertext = raw.subarray(12, raw.length - 16);
  let lastError: unknown;
  for (const key of keys) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

export function isEncryptedValue(value: string): boolean {
  return typeof value === "string" && value.startsWith(STORAGE_VALUE_PREFIX);
}
