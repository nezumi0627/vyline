/**
 * storage/accountSettingsStore.ts — アカウントごとの設定 (account_settings) の読み書き
 *
 * 1 項目を 1 行で持つので、2 台の端末が別の項目を同時に変えても、どちらも残る。
 */
import { sqlite } from "./sqlite.js";

/** `file` は前の版の settings.json から写した値。ブラウザから最初に写す値で置き換えてよい。 */
type Source = "user" | "file";
type Row = { key: string; value: string; updated_at: number };

/** 背景画像は大きいので、`readAccountItem` で別に読む。 */
export function readAccountItems(mid: string, except: string): Record<string, unknown> {
  const rows = sqlite
    .query("SELECT key, value FROM account_settings WHERE mid = ? AND key <> ?")
    .all(mid, except) as Row[];
  return Object.fromEntries(
    rows.flatMap(({ key, value }) => {
      try {
        return [[key, JSON.parse(value) as unknown]];
      } catch {
        return [];
      }
    }),
  );
}

export function readAccountItem(
  mid: string,
  key: string,
): { value: unknown; updatedAt: number } | null {
  const row = sqlite
    .query("SELECT value, updated_at FROM account_settings WHERE mid = ? AND key = ?")
    .get(mid, key) as Row | null;
  try {
    return row && { value: JSON.parse(row.value) as unknown, updatedAt: row.updated_at };
  } catch {
    return null;
  }
}

export function accountItemUpdatedAt(mid: string, key: string): number | null {
  const row = sqlite
    .query("SELECT updated_at FROM account_settings WHERE mid = ? AND key = ?")
    .get(mid, key) as Row | null;
  return row?.updated_at ?? null;
}

/** 書いた項目だけを変える。`missingOnly` なら、もうある項目はそのままにする。 */
export function writeAccountItems(
  mid: string,
  items: Record<string, unknown>,
  { missingOnly = false, source = "user" as Source } = {},
): void {
  const insert = sqlite.query(`INSERT INTO account_settings (mid, key, value, updated_at)
    VALUES (?, ?, ?, ?) ON CONFLICT (mid, key) DO UPDATE
    SET value = excluded.value, updated_at = excluded.updated_at
    ${missingOnly ? "WHERE account_settings.updated_at = 0 AND excluded.updated_at > 0" : ""}`);
  const now = source === "file" ? 0 : Date.now();
  sqlite
    .transaction(() => {
      for (const [key, value] of Object.entries(items)) {
        insert.run(mid, key, JSON.stringify(value), now);
      }
    })
    .immediate();
}

export function deleteAccountItems(mid: string, keys: string[]): void {
  const remove = sqlite.query("DELETE FROM account_settings WHERE mid = ? AND key = ?");
  sqlite
    .transaction(() => {
      for (const key of keys) remove.run(mid, key);
    })
    .immediate();
}
