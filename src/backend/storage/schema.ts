/**
 * vyline.sqlite の表の定義。変えたら `bun run db:generate` で SQL を作り、migrations/index.ts に足す。
 *
 * ここに無いもの: 検索用の chat_messages_fts_v1 (FTS5 は Drizzle で書けない。chatStoreRelational.ts が作る)、
 * square.sqlite と通話録音の DB (別のファイル)、古い版だけが使った表 (移行のために読むだけで、消さない)。
 */
import { type SQL, desc, sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const appAccounts = sqliteTable("app_accounts", {
  account_id: text().primaryKey(),
  dir_name: text().notNull(),
  registered_at: text().notNull(),
});

/** `migrateOnce()` で 1 回だけ行うデータの移行の記録。表を変える SQL の記録は Drizzle の `__drizzle_migrations`。 */
export const appMigrations = sqliteTable("app_migrations", {
  name: text().primaryKey(),
  applied_at: text().notNull(),
});

export const protocolKv = sqliteTable(
  "protocol_kv",
  {
    account_id: text().notNull(),
    key: text().notNull(),
    value: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.account_id, t.key] })],
);

/** アカウントごとの設定。1 項目を 1 行 (`value` は JSON) で持ち、項目ごとに後から保存した値が残る。 */
export const accountSettings = sqliteTable(
  "account_settings",
  {
    mid: text().notNull(),
    key: text().notNull(),
    value: text().notNull(),
    updated_at: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.mid, t.key] })],
);

export const blockedContacts = sqliteTable(
  "blocked_contacts",
  {
    account_id: text().notNull(),
    mid: text().notNull(),
    updated_at: text()
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (t) => [
    primaryKey({ columns: [t.account_id, t.mid] }),
    index("idx_blocked_contacts_account").on(t.account_id, t.mid),
  ],
);

export const chatRecords = sqliteTable(
  "chat_records_v2",
  {
    account_id: text().notNull(),
    mid: text().notNull(),
    name: text().notNull(),
    kind: text().notNull(),
    has_messages: integer().notNull(),
    last_message_time: integer(),
    last_message_id: text(),
    last_message_preview: text(),
    thumbnail_url: text(),
    unread_count: integer(),
    is_official: integer(),
    updated_at: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.account_id, t.mid] })],
);

const messageKey = {
  account_id: text().notNull(),
  chat_mid: text().notNull(),
  message_id: text().notNull(),
};

const messageBody = {
  ...messageKey,
  from_mid: text().notNull(),
  to_mid: text().notNull(),
  text: text(),
  content_type: text().notNull(),
  created_time: integer().notNull(),
  is_my_message: integer().notNull(),
  metadata_state: integer().notNull().default(0),
  read_count: integer(),
  read_by_present: integer().notNull().default(0),
  seen: integer(),
  related_message_id: text(),
  related_message_present: integer().notNull().default(0),
  sticker_animated: integer(),
  sticker_sticky: integer(),
  reactions_present: integer().notNull().default(0),
  saved_at: text(),
  message_state: text(),
};

export const chatMessages = sqliteTable(
  "chat_messages_v2",
  {
    ...messageBody,
    history_present: integer().notNull().default(0),
    is_deleted: integer().notNull().default(0),
    deleted_at: text(),
  },
  (t) => {
    const notNumeric: SQL = sql`${t.message_id} GLOB '*[^0-9]*' OR ${t.message_id} = ''`;
    return [
      primaryKey({ columns: [t.account_id, t.chat_mid, t.message_id] }),
      index("chat_messages_v2_order_idx").on(
        t.account_id,
        t.chat_mid,
        desc(t.created_time),
        sql`CASE WHEN ${notNumeric} THEN 1 ELSE 0 END DESC`,
        sql`CASE WHEN ${notNumeric} THEN 0 ELSE length(${t.message_id}) END DESC`,
        desc(t.message_id),
      ),
      index("chat_messages_v2_id_idx").on(t.account_id, t.message_id),
    ];
  },
);

export const chatMessageSnapshots = sqliteTable("chat_message_snapshots_v2", messageBody, (t) => [
  primaryKey({ columns: [t.account_id, t.chat_mid, t.message_id] }),
]);

/** 本文は消えても、取り込み直しで戻らないように番号だけ残す。 */
export const chatMessageTombstones = sqliteTable("chat_message_tombstones_v2", messageKey, (t) => [
  primaryKey({ columns: [t.account_id, t.chat_mid, t.message_id] }),
]);

export const chatMessageMetadata = sqliteTable(
  "chat_message_metadata_v2",
  {
    ...messageKey,
    owner: text().notNull(),
    key: text().notNull(),
    value: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.account_id, t.chat_mid, t.message_id, t.owner, t.key] })],
);

export const chatMessageReaders = sqliteTable(
  "chat_message_readers_v2",
  {
    ...messageKey,
    owner: text().notNull(),
    position: integer().notNull(),
    reader_mid: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.account_id, t.chat_mid, t.message_id, t.owner, t.position] })],
);

export const chatMessageReactions = sqliteTable(
  "chat_message_reactions_v2",
  {
    ...messageKey,
    owner: text().notNull(),
    position: integer().notNull(),
    from_mid: text().notNull(),
    at_millis: integer().notNull(),
    reaction_type: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.account_id, t.chat_mid, t.message_id, t.owner, t.position] })],
);

export const chatMessageHistory = sqliteTable(
  "chat_message_history_v2",
  {
    ...messageKey,
    position: integer().notNull(),
    state: text().notNull(),
    text: text(),
    content_type: text().notNull(),
    updated_time: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.account_id, t.chat_mid, t.message_id, t.position] })],
);

export const chatAccountState = sqliteTable("chat_account_state_v2", {
  account_id: text().primaryKey(),
  last_op_revision: text(),
  chats_synced_at: text(),
});

export const chatOperationSyncCursor = sqliteTable("chat_operation_sync_cursor_v1", {
  account_id: text().primaryKey(),
  revision: text().notNull(),
  global_revision: text().notNull(),
  individual_revision: text().notNull(),
  updated_at: text().notNull(),
});

export const chatOperationInbox = sqliteTable(
  "chat_operation_inbox_v1",
  {
    account_id: text().notNull(),
    batch_id: text().notNull(),
    payload_json: text().notNull(),
    revision: text().notNull(),
    global_revision: text().notNull(),
    individual_revision: text().notNull(),
    created_at: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.account_id, t.batch_id] }),
    index("chat_operation_inbox_v1_order_idx").on(t.account_id, t.created_at, t.batch_id),
  ],
);

export const talkEventOutbox = sqliteTable(
  "talk_event_outbox_v1",
  {
    account_id: text().notNull(),
    seq: integer().notNull(),
    payload_json: text().notNull(),
    created_at: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.account_id, t.seq] }),
    index("talk_event_outbox_v1_created_idx").on(t.account_id, t.seq),
  ],
);

export const talkEventOutboxState = sqliteTable("talk_event_outbox_state_v1", {
  account_id: text().primaryKey(),
  last_seq: integer().notNull(),
});

export const chatBoxOrder = sqliteTable(
  "chat_box_order_v2",
  {
    account_id: text().notNull(),
    position: integer().notNull(),
    chat_mid: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.account_id, t.position] })],
);

export const chatMessagesSynced = sqliteTable(
  "chat_messages_synced_v2",
  {
    account_id: text().notNull(),
    chat_mid: text().notNull(),
    synced_at: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.account_id, t.chat_mid] })],
);

export const chatLocalRead = sqliteTable(
  "chat_local_read_v2",
  {
    account_id: text().notNull(),
    chat_mid: text().notNull(),
    message_id: text().notNull(),
    at: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.account_id, t.chat_mid] })],
);

export const readChat = sqliteTable(
  "read_chat_v4",
  {
    account_id: text().notNull(),
    chat_mid: text().notNull(),
    state_version: integer().notNull().default(0),
    source: text().notNull(),
    observed_at: text().notNull(),
    attempted_at: text().notNull(),
    fail_streak: integer().notNull().default(0),
    stale: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.account_id, t.chat_mid] })],
);

export const readReader = sqliteTable(
  "read_reader_v4",
  {
    account_id: text().notNull(),
    chat_mid: text().notNull(),
    reader_mid: text().notNull(),
    latest_end_message_id: text().notNull(),
    latest_end_order_key: text().notNull(),
    latest_end_time: text(),
    interval_count: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.account_id, t.chat_mid, t.reader_mid] })],
);

export const readInterval = sqliteTable(
  "read_interval_v4",
  {
    account_id: text().notNull(),
    chat_mid: text().notNull(),
    reader_mid: text().notNull(),
    start_message_id: text().notNull(),
    end_message_id: text().notNull(),
    start_order_key: text().notNull(),
    end_order_key: text().notNull(),
    start_time: text(),
    end_time: text(),
    observed_at: text().notNull(),
  },
  (t) => [
    primaryKey({
      columns: [t.account_id, t.chat_mid, t.reader_mid, t.start_message_id, t.end_message_id],
    }),
    index("read_interval_v4_message_idx").on(
      t.account_id,
      t.chat_mid,
      t.start_order_key,
      t.end_order_key,
      t.reader_mid,
    ),
    index("read_interval_v4_reader_idx").on(
      t.account_id,
      t.chat_mid,
      t.reader_mid,
      t.start_order_key,
      t.end_order_key,
    ),
  ],
);
