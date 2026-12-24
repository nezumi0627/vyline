import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { getSqliteDurability } from "./sqliteConfig.js";
import { getDataDir } from "./dataDir.js";

let connection: Database | undefined;
let connectionPath: string | undefined;

/**
 * WAL モードの副ファイル（-wal / -shm）も DB 本体と同じ 0600 に締める。
 * SQLite は通常 DB ファイルのモードを引き継いで副ファイルを作るが、既存
 * ファイルや umask 経路に依存しないよう明示する。存在しない副ファイルは
 * 無視する（-wal は初回書き込み時まで作られない）。
 */
function tightenSqliteSidecars(path: string): void {
  if (process.platform === "win32") return;
  for (const suffix of ["-wal", "-shm"]) {
    const sidecar = `${path}${suffix}`;
    if (!existsSync(sidecar)) continue;
    try {
      chmodSync(sidecar, 0o600);
    } catch {
      /* best-effort: 本体 0600 が主防御 */
    }
  }
}

function getDatabase(): Database {
  const dataDir = getDataDir();
  // VYLINE_SQLITE_PATH lets deployments keep the database on a different
  // filesystem than the rest of the data dir (e.g. local disk while the
  // data dir is a network mount). Defaults to <dataDir>/vyline.sqlite.
  const path = process.env.VYLINE_SQLITE_PATH ?? join(dataDir, "vyline.sqlite");
  if (connection) {
    if (connectionPath !== path)
      throw new Error("VYLINE_DATA_DIR cannot change after SQLite initialization");
    return connection;
  }
  const durability = getSqliteDurability(process.env);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const dbDir = dirname(path);
  const dbDirExisted = existsSync(dbDir);
  mkdirSync(dbDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    chmodSync(dataDir, 0o700);
    // Only tighten the database directory when this process created it;
    // an existing directory may be shared with other stores.
    if (!dbDirExisted) chmodSync(dbDir, 0o700);
  }
  const db = new Database(path);
  if (process.platform !== "win32") chmodSync(path, 0o600);
  const journal = db.query(`PRAGMA journal_mode = ${durability.journalMode}`).get() as {
    journal_mode?: string;
  } | null;
  if (journal?.journal_mode?.toUpperCase() !== durability.journalMode) {
    db.close();
    throw new Error(`SQLite could not enable ${durability.journalMode} journal mode`);
  }
  // -shm は WAL 有効化時点で作られる。初回書き込みで作られる -wal は
  // スキーマ作成後に締める。
  tightenSqliteSidecars(path);
  db.exec(`
  PRAGMA synchronous = ${durability.synchronous};
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS app_accounts (
    account_id TEXT PRIMARY KEY,
    dir_name TEXT NOT NULL,
    registered_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS app_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  );
`);
  tightenSqliteSidecars(path);
  connection = db;
  connectionPath = path;
  return db;
}

// Delay disk access until a storage operation occurs. This keeps pure imports
// and offline test discovery from touching the user's persistent data.
export const sqlite = new Proxy({} as Database, {
  get(_target, property) {
    const db = getDatabase();
    const value = Reflect.get(db, property, db);
    return typeof value === "function" ? value.bind(db) : value;
  },
});

export function closeSqlite(): void {
  connection?.close();
  connection = undefined;
  connectionPath = undefined;
}

/** Run a legacy import exactly once and record it atomically with its writes. */
export function migrateOnce(name: string, migrate: () => void): void {
  sqlite
    .transaction(() => {
      if (sqlite.query("SELECT 1 FROM app_migrations WHERE name = ?").get(name)) return;
      migrate();
      sqlite
        .query("INSERT INTO app_migrations (name, applied_at) VALUES (?, ?)")
        .run(name, new Date().toISOString());
    })
    .immediate();
}
