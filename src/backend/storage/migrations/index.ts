import type { Database } from "bun:sqlite";
import { SQLiteBunSession } from "drizzle-orm/bun-sqlite/session";
import type { MigrationMeta } from "drizzle-orm/migrator";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import journal from "./meta/_journal.json";
import init from "./0000_init.sql" with { type: "text" };
import accountSettings from "./0001_account_settings.sql" with { type: "text" };

/**
 * 当てる SQL。フォルダから読む Drizzle の migrate() は、1 つの実行ファイルにした配布版では
 * 使えないので、import で埋め込む。`bun run db:generate` で増えたファイルはここに足す。
 * 公開した SQL は書き換えない (もう当てた DB には 2 度と当たらない)。
 */
const files: Record<string, string> = {
  "0000_init": init,
  "0001_account_settings": accountSettings,
};

const migrations: MigrationMeta[] = journal.entries.map(({ tag, when, breakpoints }) => {
  const query = files[tag];
  if (query === undefined) throw new Error(`migrations/index.ts に ${tag} がありません`);
  return {
    sql: query.split("--> statement-breakpoint"),
    bps: breakpoints,
    folderMillis: when,
    hash: new Bun.CryptoHasher("sha256").update(query).digest("hex"),
  };
});

/** まだ当てていない SQL を 1 つのトランザクションで当てる。途中で切れたら何も変わらず、次の起動でやり直す。 */
export function migrateSchema(db: Database): void {
  addLegacyColumns(db);
  const dialect = new SQLiteSyncDialect();
  const run = () => dialect.migrate(migrations, new SQLiteBunSession(db, dialect, undefined));
  try {
    run();
  } catch {
    // 別のプロセス (CLI・MCP) と同時に始まり、向こうが先に当て終えたときは、やり直せば通る。
    run();
  }
}

/** Drizzle の前の版で作った chat_messages_v2 には、この 2 列が無いことがある。0000_init は表があれば何もしない。 */
function addLegacyColumns(db: Database): void {
  const missing = () => {
    const columns = db.query("PRAGMA table_info(chat_messages_v2)").all() as Array<{
      name: string;
    }>;
    if (!columns.length) return [];
    return ["is_deleted INTEGER NOT NULL DEFAULT 0", "deleted_at TEXT"].filter(
      (added) => !columns.some((column) => added.startsWith(`${column.name} `)),
    );
  };
  if (!missing().length) return;
  // 書き込みのロックを取ってから見直す。別のプロセスが先に足しているかもしれない。
  db.transaction(() => {
    for (const column of missing()) db.run(`ALTER TABLE chat_messages_v2 ADD COLUMN ${column}`);
  }).immediate();
}
