/**
 * service/preferencesService.ts — アカウントごとの画面の設定
 *
 * トークごとの設定は `chat:<MID>:<項目>` の行に分けて持つ。
 */
import type { Preferences } from "@vyline/types";
import {
  COPIED,
  accountItemUpdatedAt,
  readAccountItem,
  readAccountItems,
  writeAccountItems,
} from "../storage/accountSettingsStore.js";
import { importSettingsFile } from "./accountSettingsService.js";
import {
  CHAT_PREFERENCE_KEYS,
  PREFERENCE_KEYS,
  StoredPreferencesSchema,
} from "./preferencesSchema.js";

const CHAT_IMAGE = "chatImage";
const CHAT_ITEM = /^chat:([a-z][0-9a-z-]*):(\w+)$/i;

/** 保存する行の形にする。知らない項目は落とす。 */
export function preferenceItems(preferences: Preferences): Record<string, unknown> {
  const entries: Array<[string, unknown]> = PREFERENCE_KEYS.map((key) => [key, preferences[key]]);
  for (const [mid, chat] of Object.entries(preferences.chats ?? {})) {
    for (const key of CHAT_PREFERENCE_KEYS) entries.push([`chat:${mid}:${key}`, chat[key]]);
  }
  return Object.fromEntries(
    entries.filter(
      ([key, value]) => value !== undefined && (!key.startsWith("chat:") || CHAT_ITEM.test(key)),
    ),
  );
}

/** 既読を送らない設定だけを取り出す。写すときや引き継ぎで消えると、相手に既読が付いて戻せない。 */
export function readRefusals({ readReceipts, chats = {} }: Preferences): Preferences {
  return {
    ...(readReceipts === false ? { readReceipts } : {}),
    chats: Object.fromEntries(
      Object.entries(chats)
        .filter(([, { readDisabled }]) => readDisabled)
        .map(([id]) => [id, { readDisabled: true }]),
    ),
  };
}

export function loadPreferences(mid: string): Preferences {
  importSettingsFile(mid);
  const items = readAccountItems(mid, CHAT_IMAGE);
  // 既読の設定が壊れて読めないときは、送らないほうにする。
  if ("readReceipts" in items && typeof items.readReceipts !== "boolean") {
    items.readReceipts = false;
  }
  const chats = new Map<string, Record<string, unknown>>();
  for (const [key, value] of Object.entries(items)) {
    const [, chatMid, name] = CHAT_ITEM.exec(key) ?? [];
    if (!chatMid || !name) continue;
    chats.set(chatMid, {
      ...chats.get(chatMid),
      [name]: name === "readDisabled" ? value !== false : value,
    });
  }
  const stored = StoredPreferencesSchema.parse({ ...items, chats: Object.fromEntries(chats) });
  const known = PREFERENCE_KEYS.map((key) => [key, stored[key]]);
  return Object.fromEntries(
    [...known, ["chats", chats.size ? stored.chats : undefined]].filter(
      ([, value]) => value !== undefined,
    ),
  ) as Preferences;
}

export function savePreferences(mid: string, preferences: Preferences): Preferences {
  importSettingsFile(mid);
  writeAccountItems(mid, preferenceItems(preferences));
  return loadPreferences(mid);
}

/** ブラウザに残っている設定を写す。もうある項目は変えないが、1 台でも既読を切っていれば切る。 */
export function importPreferences(mid: string, preferences: Preferences): Preferences {
  importSettingsFile(mid);
  writeAccountItems(mid, preferenceItems(preferences), COPIED.browser);
  writeAccountItems(mid, preferenceItems(readRefusals(preferences)), COPIED.readRefusal);
  return loadPreferences(mid);
}

export function chatImageUpdatedAt(mid: string): number | null {
  return accountItemUpdatedAt(mid, CHAT_IMAGE);
}

export function loadChatImage(mid: string): { image: string; updatedAt: number | null } {
  const stored = readAccountItem(mid, CHAT_IMAGE);
  return {
    image: typeof stored?.value === "string" ? stored.value : "",
    updatedAt: stored?.updatedAt ?? null,
  };
}

export function saveChatImage(mid: string, image: string, missingOnly = false): number | null {
  const saved = missingOnly ? chatImageUpdatedAt(mid) : null;
  if (saved === null) writeAccountItems(mid, { [CHAT_IMAGE]: image });
  return saved ?? chatImageUpdatedAt(mid);
}
