import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AccountSettings, AccountSettingsPatch, LogLevel } from "@vyline/types";
import {
  deleteAccountItems,
  readAccountItems,
  writeAccountItems,
} from "../storage/accountSettingsStore.js";
import { getDataDir } from "../storage/dataDir.js";
import { safePathComponent } from "../storage/safeFile.js";
import { migrateOnce, sqlite } from "../storage/sqlite.js";
import { StoredAccountSettingsSchema } from "./accountSettingsSchema.js";

export const SETUP_TOTAL_STEPS = 5;

const PREFIX = "account:";
type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function defaultAccountSettings(): AccountSettings {
  return {
    schemaVersion: 1,
    setup: { completed: false, step: 0 },
    displayName: "",
    notifications: { enabled: true, sounds: true },
    storage: {},
    privacy: { includeMessageTextInLogs: false },
    debug: { enabled: true, retentionDays: 14, level: "info", allowAutoShare: false },
    handoff: {},
    performance: { maxCachedMessages: 120 },
    layout: { initialTab: "home" },
    auth: { tokenRefreshLeadSeconds: 7 * 24 * 60 * 60 },
  };
}

function pathFor(mid: string): string {
  return join(getDataDir(), "accounts", safePathComponent(mid), "settings.json");
}

/** 無い項目と、形に合わない項目 (引き継ぎの取り込みや手での編集で入る) を既定値にする。 */
function migrate(stored: unknown): AccountSettings {
  const value = StoredAccountSettingsSchema.parse(stored);
  const base = defaultAccountSettings();
  return {
    ...base,
    ...value,
    setup: { ...base.setup, ...(value.setup ?? {}) },
    notifications: { ...base.notifications, ...(value.notifications ?? {}) },
    storage: { ...base.storage, ...(value.storage ?? {}) },
    privacy: { ...base.privacy, ...(value.privacy ?? {}) },
    debug: { ...base.debug, ...(value.debug ?? {}) },
    handoff: { ...base.handoff, ...(value.handoff ?? {}) },
    performance: { ...base.performance, ...(value.performance ?? {}) },
    layout: { ...base.layout, ...(value.layout ?? {}) },
    auth: { ...base.auth, ...(value.auth ?? {}) },
  };
}

/** `{ setup: { step: 1 } }` と `{ "account:setup.step": 1 }` を行き来する。 */
function toItems(settings: Json): Json {
  return Object.fromEntries(
    Object.entries(settings).flatMap(([section, value]) =>
      isRecord(value)
        ? Object.entries(value).map(([key, item]) => [`${PREFIX}${section}.${key}`, item])
        : [[`${PREFIX}${section}`, value]],
    ),
  );
}

function fromItems(items: Json): Json {
  const settings = new Map<string, unknown>();
  for (const [path, value] of Object.entries(items)) {
    const [, section, key] = /^account:([^.]+)(?:\.(.+))?$/.exec(path) ?? [];
    if (!section) continue;
    const current = settings.get(section);
    settings.set(section, key ? { ...(isRecord(current) ? current : {}), [key]: value } : value);
  }
  return Object.fromEntries(settings);
}

/**
 * 前の版の settings.json にあって、画面の設定に移した項目を取り除く。
 * 既定値と違う値は、画面の設定としての値も返す。
 */
function splitFileSettings(file: Json): { settings: Json; preferences: Json } {
  const { theme: _theme, ...settings } = file;
  const moved = (section: string, key: string) => {
    const value = settings[section];
    if (!isRecord(value)) return undefined;
    const { [key]: item, ...rest } = value;
    settings[section] = rest;
    return item;
  };
  moved("storage", "autoDownload");
  moved("layout", "compact");
  return {
    preferences: {
      ...(moved("privacy", "showReadReceipts") === false ? { readReceipts: false } : {}),
      ...(moved("performance", "reducedMotion") === true ? { animationMode: "none" } : {}),
    },
    settings,
  };
}

/** 前の版の settings.json を 1 回だけ写す。ファイルは残す。 */
export function importSettingsFile(mid: string): void {
  const path = join(getDataDir(), "accounts", safePathComponent(mid), "settings.json");
  if (importedFiles.has(path) || !existsSync(path)) return;
  migrateOnce(`account-settings-json-v1:${mid}`, () => {
    let file: unknown;
    try {
      file = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return; // 前の版でも、読めないファイルは既定値として扱っていた。
    }
    if (!isRecord(file)) return;
    const { settings, preferences } = splitFileSettings(file);
    writeAccountItems(
      mid,
      { ...toItems(settings), ...preferences },
      { missingOnly: true, source: "file" },
    );
  });
  importedFiles.add(path);
}
const importedFiles = new Set<string>();

function readAccountSettings(mid: string): AccountSettings {
  importSettingsFile(mid);
  return migrate(fromItems(readAccountItems(mid, "chatImage")));
}

export async function loadAccountSettings(mid: string): Promise<AccountSettings> {
  return readAccountSettings(mid);
}

/** 変わった項目だけを書く。 */
function replaceAccountSettings(mid: string, value: unknown): AccountSettings {
  const next = migrate(value);
  const before = toItems(readAccountSettings(mid));
  const after = toItems(next);
  writeAccountItems(
    mid,
    Object.fromEntries(
      Object.entries(after).filter(([key, item]) => !Bun.deepEquals(item, before[key])),
    ),
  );
  deleteAccountItems(
    mid,
    Object.keys(before).filter((key) => !(key in after)),
  );
  return next;
}

export async function saveAccountSettings(
  mid: string,
  patch: AccountSettingsPatch,
): Promise<AccountSettings> {
  return sqlite
    .transaction(() => replaceAccountSettings(mid, { ...readAccountSettings(mid), ...patch }))
    .immediate();
}

/** 引き継ぎの settings.json を取り込む。前の版が作ったファイルも読む。 */
export function importAccountSettings(mid: string, file: unknown, merge: boolean): void {
  if (!isRecord(file)) throw new Error("settings.json is invalid");
  const { settings, preferences } = splitFileSettings(file);
  replaceAccountSettings(mid, { ...(merge ? readAccountSettings(mid) : {}), ...settings });
  writeAccountItems(mid, preferences, { missingOnly: true, source: "file" });
}

export async function updateSetup(
  mid: string,
  step: number,
  patch: AccountSettingsPatch,
): Promise<AccountSettings> {
  return sqlite
    .transaction(() => {
      const current = readAccountSettings(mid);
      const completed = step >= SETUP_TOTAL_STEPS;
      return replaceAccountSettings(mid, {
        ...current,
        ...patch,
        setup: {
          ...current.setup,
          step: Math.max(0, Math.min(step, SETUP_TOTAL_STEPS)),
          completed,
          ...(completed ? { completedAt: new Date().toISOString() } : {}),
        },
      });
    })
    .immediate();
}

export function isLogLevel(value: unknown): value is LogLevel {
  return value === "error" || value === "warn" || value === "info" || value === "debug";
}
