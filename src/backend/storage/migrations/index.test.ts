import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { is } from "drizzle-orm";
import { SQLiteTable, getTableConfig } from "drizzle-orm/sqlite-core";
import * as schema from "../schema.js";
import journal from "./meta/_journal.json";
import { migrateSchema } from "./index.js";
import journal from "./meta/_journal.json";

const count = (db: Database, table: string) =>
  (db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const tables = (db: Database) =>
  (
    db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{
      name: string;
    }>
  ).map((row) => row.name);

test("新しい DB は schema.ts の定義どおりになる", () => {
  const db = new Database(":memory:");
  migrateSchema(db);
  const defined = Object.values(schema)
    .filter((value) => is(value, SQLiteTable))
    .map(getTableConfig);
  expect(tables(db)).toEqual(
    [...defined.map((table) => table.name), "__drizzle_migrations"].sort(),
  );
  for (const table of defined) {
    const columns = db.query(`PRAGMA table_info(${table.name})`).all() as Array<{
      name: string;
      type: string;
      notnull: number;
      pk: number;
    }>;
    expect(
      columns.map(({ name, type, notnull }) => [name, type.toLowerCase(), notnull === 1]),
    ).toEqual(table.columns.map((column) => [column.name, column.getSQLType(), column.notNull]));
    const key = table.primaryKeys[0]?.columns ?? table.columns.filter((column) => column.primary);
    expect(
      columns
        .filter((column) => column.pk)
        .sort((a, b) => a.pk - b.pk)
        .map((column) => column.name),
    ).toEqual(key.map((column) => column.name));
    const indexes = db.query(`PRAGMA index_list(${table.name})`).all() as Array<{
      name: string;
      origin: string;
    }>;
    expect(
      indexes
        .filter((index) => index.origin === "c")
        .map((index) => index.name)
        .sort(),
    ).toEqual(table.indexes.map((index) => index.config.name).sort());
  }
});

test("前の版の DB は行を減らさずに引き継ぎ、2 度は当てない", () => {
  const db = new Database(":memory:");
  // is_deleted と deleted_at が無い頃の表と、もう使わない表。
  db.run(`CREATE TABLE app_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
    INSERT INTO app_migrations VALUES ('chat-sqlite-json-to-relational-v2', '2026-01-01');
    CREATE TABLE chat_read_cursors_v1 (account_id TEXT, chat_mid TEXT);
    INSERT INTO chat_read_cursors_v1 VALUES ('a', 'c');
    CREATE TABLE chat_messages_v2 (
      account_id TEXT NOT NULL, chat_mid TEXT NOT NULL, message_id TEXT NOT NULL,
      from_mid TEXT NOT NULL, to_mid TEXT NOT NULL, text TEXT, content_type TEXT NOT NULL,
      created_time INTEGER NOT NULL, is_my_message INTEGER NOT NULL,
      metadata_state INTEGER NOT NULL DEFAULT 0, read_count INTEGER,
      read_by_present INTEGER NOT NULL DEFAULT 0, seen INTEGER, related_message_id TEXT,
      related_message_present INTEGER NOT NULL DEFAULT 0, sticker_animated INTEGER,
      sticker_sticky INTEGER, reactions_present INTEGER NOT NULL DEFAULT 0,
      saved_at TEXT, message_state TEXT, history_present INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(account_id, chat_mid, message_id)
    )`);
  const insert = db.query(`INSERT INTO chat_messages_v2 (account_id, chat_mid, message_id, from_mid,
    to_mid, text, content_type, created_time, is_my_message) VALUES ('a', 'c', ?, 'u', 'c', ?, 'TEXT', 1, 0)`);
  for (let i = 0; i < 100; i++) insert.run(String(i), `text ${i}`);

  migrateSchema(db);
  migrateSchema(db);

  expect(count(db, "chat_messages_v2")).toBe(100);
  expect(count(db, "app_migrations")).toBe(1);
  expect(count(db, "chat_read_cursors_v1")).toBe(1);
  expect(count(db, "__drizzle_migrations")).toBe(journal.entries.length);
  expect(
    db
      .query("SELECT text, is_deleted, deleted_at FROM chat_messages_v2 WHERE message_id='7'")
      .get(),
  ).toEqual({ text: "text 7", is_deleted: 0, deleted_at: null });
});

test("途中で失敗したら何も残さず、次にやり直せる", () => {
  const db = new Database(":memory:");
  // 後ろのほうの索引が作れない形の表を先に置く。
  db.run("CREATE TABLE talk_event_outbox_v1 (account_id TEXT)");
  expect(() => migrateSchema(db)).toThrow();
  expect(tables(db)).toEqual(["__drizzle_migrations", "talk_event_outbox_v1"]);
  expect(count(db, "__drizzle_migrations")).toBe(0);

  db.run("DROP TABLE talk_event_outbox_v1");
  migrateSchema(db);
  expect(count(db, "__drizzle_migrations")).toBe(journal.entries.length);
  expect(tables(db)).toContain("chat_messages_v2");
});

test("後の日時の SQL が先に当たっていても、まだの SQL を飛ばさない", () => {
  const db = new Database(":memory:");
  migrateSchema(db);
  // 0000_init だけが、まだ当たっていない状態にする。
  db.run("UPDATE __drizzle_migrations SET created_at = 9e12 WHERE created_at = ?", [
    journal.entries[0]!.when,
  ]);
  db.run("DROP TABLE talk_event_outbox_v1");
  migrateSchema(db);
  expect(tables(db)).toContain("talk_event_outbox_v1");
});
