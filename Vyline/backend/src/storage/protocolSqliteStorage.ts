/** Account-scoped protocol key/value storage backed by the shared SQLite database. */

import { existsSync, readFileSync } from "node:fs";
import type { BaseStorage, Storage } from "@vyline/protocol/stack/storage";
import { migrateOnce, sqlite } from "./sqlite.js";
import { childLogger } from "../logger.js";
import { decryptValue, encryptValue, isEncryptedValue } from "./storageKey.js";

const log = childLogger("protocolSqliteStorage");

type ProtocolValue = Storage["Value"];

const GROUP_KEY_PREFIX = "e2eeGroupKeys:";
const PUBLIC_KEY_PREFIX = "e2eePublicKeys:";

/** Caches that callers fetch from LINE again when they are missing. */
function isRefetchable(key: string): boolean {
  return key.startsWith(GROUP_KEY_PREFIX) || key.startsWith(PUBLIC_KEY_PREFIX);
}

function ensureSchema(): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS protocol_kv (
      account_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY(account_id, key)
    );
  `);
}

/**
 * Decrypt a stored row value. Rows written before encryption are legacy
 * plaintext JSON and are returned as-is so existing installs keep working;
 * callers re-encrypt them on read (see `get`).
 */
async function decryptStoredValue(raw: string): Promise<string> {
  if (!isEncryptedValue(raw)) return raw;
  try {
    return await decryptValue(raw);
  } catch (err) {
    throw new Error(
      `stored protocol value could not be decrypted (storage key changed or data corrupted). Re-login to re-create the affected keys: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function ensureLegacyImported(accountId: string, legacyPath: string): Promise<void> {
  ensureSchema();
  const migrationName = `protocol-kv-json-v1:${accountId}`;
  if (sqlite.query("SELECT 1 FROM app_migrations WHERE name=?").get(migrationName)) return;

  let legacy: Record<string, ProtocolValue> | null = null;
  if (existsSync(legacyPath)) {
    const parsed: unknown = JSON.parse(readFileSync(legacyPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new TypeError("Legacy protocol storage must contain a JSON object");
    }
    legacy = parsed as Record<string, ProtocolValue>;
  }

  // protocol.json may hold the refresh token in its encrypted form
  // (written by saveRefreshToken). Translate it to the `refreshToken` key
  // the protocol stack reads, and never import the envelope itself.
  if (legacy && typeof legacy.refreshTokenEncrypted === "string") {
    try {
      const refreshToken = await decryptValue(legacy.refreshTokenEncrypted);
      legacy = { ...legacy, refreshToken };
    } catch (err) {
      log.warn(
        { accountId, err },
        "could not decrypt legacy refreshToken; importing remaining protocol keys without it",
      );
    }
    // biome-ignore lint/performance/noDelete: the envelope must not be imported as a protocol key.
    delete legacy.refreshTokenEncrypted;
  }

  // Encrypt every value before the (synchronous) migration transaction.
  const encrypted: Array<[string, string]> = [];
  if (legacy) {
    for (const [key, value] of Object.entries(legacy)) {
      const serialized = JSON.stringify(value);
      if (serialized === undefined) continue;
      encrypted.push([key, await encryptValue(serialized)]);
    }
  }

  migrateOnce(migrationName, () => {
    if (encrypted.length === 0) return;
    const insert = sqlite.query(
      "INSERT OR IGNORE INTO protocol_kv(account_id,key,value) VALUES(?,?,?)",
    );
    for (const [key, value] of encrypted) insert.run(accountId, key, value);
  });
}

export class ProtocolSqliteStorage implements BaseStorage {
  constructor(
    private readonly accountId: string,
    private readonly legacyPath: string,
  ) {}

  async get(key: Storage["Key"]): Promise<ProtocolValue | undefined> {
    await ensureLegacyImported(this.accountId, this.legacyPath);
    const row = sqlite
      .query("SELECT value FROM protocol_kv WHERE account_id=? AND key=?")
      .get(this.accountId, key) as { value: string } | null;
    if (!row) return undefined;
    let plaintext: string;
    try {
      plaintext = await decryptStoredValue(row.value);
    } catch (err) {
      // Report an unreadable cache as missing so it is fetched again; the
      // row is only replaced once that succeeds.
      if (!isRefetchable(key)) throw err;
      log.debug({ err, key }, "cached key is unreadable; treating it as missing");
      return undefined;
    }
    // Lazy migration: a legacy plaintext row is re-encrypted on first read
    // so old installs converge to encrypted storage without re-login.
    // Best effort: the value is already readable, so a failed re-encrypt
    // must not turn a working read into an error.
    if (!isEncryptedValue(row.value)) {
      try {
        sqlite
          .query("UPDATE protocol_kv SET value=? WHERE account_id=? AND key=?")
          .run(await encryptValue(plaintext), this.accountId, key);
      } catch (err) {
        log.warn({ err, key }, "legacy protocol value stays plaintext; re-encryption failed");
      }
    }
    return JSON.parse(plaintext) as ProtocolValue;
  }

  async set(key: Storage["Key"], value: ProtocolValue): Promise<void> {
    await ensureLegacyImported(this.accountId, this.legacyPath);
    const serialized = JSON.stringify(value);
    if (serialized === undefined)
      throw new TypeError(`Unsupported protocol storage value for key: ${key}`);
    sqlite
      .query(`INSERT INTO protocol_kv(account_id,key,value) VALUES(?,?,?)
      ON CONFLICT(account_id,key) DO UPDATE SET value=excluded.value`)
      .run(this.accountId, key, await encryptValue(serialized));
  }

  /**
   * Delete a row. An unreadable group key is kept: callers delete it as a
   * bad E2EE key, but the storage key is the problem, and LINE may not
   * hand the group key out again.
   */
  async delete(key: Storage["Key"]): Promise<void> {
    await ensureLegacyImported(this.accountId, this.legacyPath);
    if (key.startsWith(GROUP_KEY_PREFIX)) {
      const row = sqlite
        .query("SELECT value FROM protocol_kv WHERE account_id=? AND key=?")
        .get(this.accountId, key) as { value: string } | null;
      if (!row) return;
      try {
        await decryptStoredValue(row.value);
      } catch (err) {
        log.warn({ err, key }, "group key is unreadable with the current storage key; keeping it");
        return;
      }
    }
    sqlite.query("DELETE FROM protocol_kv WHERE account_id=? AND key=?").run(this.accountId, key);
  }

  /**
   * Read a row without running the legacy import. Fallback only: when the
   * import cannot run (e.g. a corrupt legacy protocol.json), rows already
   * in protocol_kv — including a freshly saved refresh token — must still
   * be readable instead of failing the pre-refresh decision.
   */
  async getDirect(key: Storage["Key"]): Promise<ProtocolValue | undefined> {
    ensureSchema();
    const row = sqlite
      .query("SELECT value FROM protocol_kv WHERE account_id=? AND key=?")
      .get(this.accountId, key) as { value: string } | null;
    if (!row) return undefined;
    // Rows written by set() are enc:v1: envelopes, not JSON. Parsing one
    // directly throws, which made getProtocolTokenState's fallback report
    // "no refresh token" even though protocol_kv held a valid encrypted
    // one (e.g. when the legacy protocol.json is corrupt). Decrypt first,
    // like get() does; plaintext rows from setDirect() pass through.
    const plaintext = isEncryptedValue(row.value) ? await decryptStoredValue(row.value) : row.value;
    return JSON.parse(plaintext) as ProtocolValue;
  }

  /**
   * Write a row without running the legacy import. Fallback only, paired
   * with `getDirect`: a new refresh token is persisted even when the
   * legacy file is unreadable. The import marker is only recorded on
   * success, so the import is retried on the next normal access — fixing
   * the legacy file later still imports its remaining keys, and the
   * direct-written row wins over the stale legacy value (INSERT OR IGNORE).
   */
  async setDirect(key: Storage["Key"], value: ProtocolValue): Promise<void> {
    ensureSchema();
    const serialized = JSON.stringify(value);
    if (serialized === undefined)
      throw new TypeError(`Unsupported protocol storage value for key: ${key}`);
    sqlite
      .query(`INSERT INTO protocol_kv(account_id,key,value) VALUES(?,?,?)
      ON CONFLICT(account_id,key) DO UPDATE SET value=excluded.value`)
      .run(this.accountId, key, serialized);
  }

  async clear(): Promise<void> {
    await ensureLegacyImported(this.accountId, this.legacyPath);
    sqlite.query("DELETE FROM protocol_kv WHERE account_id=?").run(this.accountId);
  }

  /**
   * Delete this account's rows without running the legacy import. For
   * account deletion: importing a legacy protocol.json first would
   * re-create rows that are about to be deleted, and a corrupt legacy
   * file must not block the wipe.
   */
  async clearDirect(): Promise<void> {
    ensureSchema();
    sqlite.query("DELETE FROM protocol_kv WHERE account_id=?").run(this.accountId);
  }

  async migrate(target: BaseStorage): Promise<void> {
    await ensureLegacyImported(this.accountId, this.legacyPath);
    const rows = sqlite
      .query("SELECT key,value FROM protocol_kv WHERE account_id=? ORDER BY key")
      .all(this.accountId) as Array<{ key: string; value: string }>;
    for (const row of rows) {
      const plaintext = await decryptStoredValue(row.value);
      await target.set(row.key, JSON.parse(plaintext) as ProtocolValue);
    }
  }
}
