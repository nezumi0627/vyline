import type { Database } from "bun:sqlite";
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

const migrations = journal.entries.map(({ tag, when }) => {
  const query = files[tag];
  if (query === undefined) throw new Error(`migrations/index.ts に ${tag} がありません`);
  return { query, when };
});

/**
 * まだ当てていない SQL を 1 つのトランザクションで当てる。途中で切れたら何も変わらず、次の起動でやり直す。
 * 記録する表は Drizzle と同じ形。Drizzle の migrate() は、別のプロセス (CLI・MCP) と同時に始まると
 * 待たずに失敗し、並行する PR で日時が前後した SQL を飛ばすので使わない。
 */
export function migrateSchema(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS __drizzle_migrations
    (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)`);
  const pending = () => {
    const applied = new Set(
      db
        .query("SELECT created_at FROM __drizzle_migrations")
        .values()
        .map(([when]) => Number(when)),
    );
    return migrations.filter(({ when }) => !applied.has(when));
  };
  if (!pending().length) return;
  // 書き込みのロックを取ってから見直す。別のプロセスが先に当てているかもしれない。
  db.transaction(() => {
    addLegacyColumns(db);
    for (const { query, when } of pending()) {
      for (const statement of query.split("--> statement-breakpoint")) db.run(statement);
      const hash = new Bun.CryptoHasher("sha256").update(query).digest("hex");
      db.query("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)").run(hash, when);
    }
  }).immediate();
}

/** Drizzle の前の版で作った chat_messages_v2 には、この 2 列が無いことがある。0000_init は表があれば何もしない。 */
function addLegacyColumns(db: Database): void {
  const columns = db.query("PRAGMA table_info(chat_messages_v2)").all() as Array<{ name: string }>;
  if (!columns.length) return;
  for (const added of ["is_deleted INTEGER NOT NULL DEFAULT 0", "deleted_at TEXT"]) {
    if (columns.some((column) => added.startsWith(`${column.name} `))) continue;
    db.run(`ALTER TABLE chat_messages_v2 ADD COLUMN ${added}`);
  }
}
