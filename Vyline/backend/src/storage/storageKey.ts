/**
 * storageKey.ts
 *
 * Backend-wide storage encryption key (SEK) for secrets at rest.
 *
 * Secrets that used to be stored as plaintext — E2EE private/group keys in
 * `protocol_kv`, `refreshToken` in `protocol.json`, `authToken` on
 * non-Windows — are now encrypted with AES-256-GCM under a single random
 * 32-byte key. The key itself is protected in this order:
 *
 * 1. `VYLINE_STORAGE_KEY` env var (base64, 32 bytes). For Docker /
 *    headless deployments: set it once and keep it stable. Losing it
 *    orphans every encrypted value (re-login is required).
 * 2. OS secure storage (Windows DPAPI / macOS Keychain / Linux Secret
 *    Service) via `secureStore.ts`. The protected blob/handle is kept in
 *    `<dataDir>/.storage-key.protected` (0600).
 * 3. A key file `<dataDir>/.storage-key` (0600) holding the raw key.
 *    This is the fallback when no OS keyring is available (e.g. Docker).
 *    It is only file-permission protection, so a loud warning is logged
 *    once per process and the operator is told to set
 *    `VYLINE_STORAGE_KEY` or provide an OS keyring instead.
 *
 * The key is resolved once per process and cached in memory. It is never
 * logged and never leaves this module except as a Buffer to the encrypt /
 * decrypt helpers below.
 *
 * Value envelope: `enc:v1:<base64(iv[12] || ciphertext || tag[16])>`,
 * AES-256-GCM with a fresh random IV per value.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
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
const KEYRING_ACCOUNT = "storage-key-v1";

let cachedKey: Buffer | undefined;
let cachedKeyPromise: Promise<Buffer> | undefined;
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
  const parsed = JSON.parse(raw) as { v?: number; key?: unknown };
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

async function resolveKeyFromOsKeyring(): Promise<Buffer | undefined> {
  if (!(await isOsSecureStorageAvailable())) return undefined;
  const protectedPath = protectedKeyFilePath();
  if (existsSync(protectedPath)) {
    const handle = (await readFile(protectedPath, "utf8")).trim();
    if (!handle) throw new Error("protected storage key file is empty");
    try {
      const key = Buffer.from(await unprotectSecret(handle), "base64");
      if (key.length !== 32) throw new Error("protected storage key has the wrong length");
      currentProtection = "os-keyring";
      return key;
    } catch (err) {
      // Never silently regenerate: that would orphan every encrypted
      // value. Tell the operator how to recover (delete the protected
      // file to start over, then re-login).
      throw new Error(
        `could not unprotect the stored storage key (OS secure storage changed or unavailable). Delete ${protectedPath} to generate a new key, then re-login; previously stored keys and tokens will need to be re-created: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  const key = randomBytes(32);
  const handle = await protectSecret(key.toString("base64"), {
    service: KEYRING_SERVICE,
    account: KEYRING_ACCOUNT,
  });
  await writePrivateFile(protectedPath, `${handle}\n`);
  currentProtection = "os-keyring";
  return key;
}

async function resolveKeyFromFile(): Promise<Buffer> {
  const path = keyFilePath();
  if (existsSync(path)) {
    const key = parseKeyFile(await readFile(path, "utf8"));
    currentProtection = "key-file";
    return key;
  }
  const key = randomBytes(32);
  await writePrivateFile(path, JSON.stringify({ v: 1, key: key.toString("base64") }));
  currentProtection = "key-file";
  return key;
}

function warnKeyFileFallback(): void {
  if (keyFileWarningLogged) return;
  keyFileWarningLogged = true;
  log.warn(
    `storage encryption key is kept in ${keyFilePath()} (file permissions only). Set ${ENV_KEY_NAME} or provide an OS keyring (Windows DPAPI / macOS Keychain / Linux Secret Service) so the key itself is OS-protected. Anyone who can read that file can decrypt the stored keys and tokens.`,
  );
}

/** Resolve (and cache) the 32-byte storage encryption key. */
export async function getStorageKey(): Promise<Buffer> {
  if (cachedKey) return cachedKey;
  if (cachedKeyPromise) return cachedKeyPromise;
  cachedKeyPromise = (async () => {
    const envKey = process.env[ENV_KEY_NAME];
    if (envKey) {
      const key = parseEnvKey(envKey);
      currentProtection = "env";
      cachedKey = key;
      return key;
    }
    const keyringKey = await resolveKeyFromOsKeyring();
    if (keyringKey) {
      cachedKey = keyringKey;
      return keyringKey;
    }
    const fileKey = await resolveKeyFromFile();
    warnKeyFileFallback();
    cachedKey = fileKey;
    return fileKey;
  })();
  try {
    return await cachedKeyPromise;
  } catch (err) {
    cachedKeyPromise = undefined;
    throw err;
  }
}

/** Encrypt a UTF-8 string into an `enc:v1:` envelope. */
export async function encryptValue(plaintext: string): Promise<string> {
  const key = await getStorageKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${STORAGE_VALUE_PREFIX}${Buffer.concat([iv, ciphertext, tag]).toString("base64")}`;
}

/** Decrypt an `enc:v1:` envelope. Throws on tampering or a wrong key. */
export async function decryptValue(envelope: string): Promise<string> {
  if (!isEncryptedValue(envelope)) throw new Error("value is not an encrypted storage value");
  const key = await getStorageKey();
  const raw = Buffer.from(envelope.slice(STORAGE_VALUE_PREFIX.length), "base64");
  if (raw.length < 12 + 16) throw new Error("encrypted storage value is too short");
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(raw.length - 16);
  const ciphertext = raw.subarray(12, raw.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

export function isEncryptedValue(value: string): boolean {
  return typeof value === "string" && value.startsWith(STORAGE_VALUE_PREFIX);
}
