import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AccountSettings, AccountSettingsPatch, LogLevel } from "@vyline/types";
import { StoredAccountSettingsSchema } from "./accountSettingsSchema.js";
import { safePathComponent, writeJsonAtomic } from "../storage/safeFile.js";
import { getDataDir } from "../storage/dataDir.js";

export const SETUP_TOTAL_STEPS = 5;
const writes = new Map<string, Promise<unknown>>();

function serialize<T>(mid: string, work: () => Promise<T>): Promise<T> {
  const next = (writes.get(mid) ?? Promise.resolve()).catch(() => undefined).then(work);
  writes.set(mid, next);
  return next.finally(() => {
    if (writes.get(mid) === next) writes.delete(mid);
  });
}

/** Run a settings-file transaction without racing normal account updates. */
export function withAccountSettingsWrite<T>(mid: string, work: () => Promise<T>): Promise<T> {
  return serialize(mid, work);
}

export function defaultAccountSettings(): AccountSettings {
  return {
    schemaVersion: 1,
    setup: { completed: false, step: 0 },
    displayName: "",
    theme: { preset: "default", mode: "system" },
    notifications: { enabled: true, sounds: true },
    storage: { autoDownload: false },
    privacy: { showReadReceipts: true, includeMessageTextInLogs: false },
    debug: { enabled: true, retentionDays: 14, level: "info", allowAutoShare: false },
    handoff: {},
    performance: { reducedMotion: false, maxCachedMessages: 120 },
    layout: { initialTab: "home", compact: false },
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
    theme: { ...base.theme, ...(value.theme ?? {}) },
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

export async function loadAccountSettings(mid: string): Promise<AccountSettings> {
  const path = pathFor(mid);
  if (!existsSync(path)) return defaultAccountSettings();
  try {
    return migrate(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return defaultAccountSettings();
  }
}

async function saveAccountSettingsUnlocked(
  mid: string,
  patch: AccountSettingsPatch,
): Promise<AccountSettings> {
  const next = migrate({ ...(await loadAccountSettings(mid)), ...patch });
  await writeJsonAtomic(pathFor(mid), next);
  return next;
}

export function saveAccountSettings(
  mid: string,
  patch: AccountSettingsPatch,
): Promise<AccountSettings> {
  return serialize(mid, () => saveAccountSettingsUnlocked(mid, patch));
}

export async function updateSetup(
  mid: string,
  step: number,
  patch: AccountSettingsPatch,
): Promise<AccountSettings> {
  return serialize(mid, async () => {
    const current = await loadAccountSettings(mid);
    const completed = step >= SETUP_TOTAL_STEPS;
    return saveAccountSettingsUnlocked(mid, {
      ...patch,
      setup: {
        ...current.setup,
        step: Math.max(0, Math.min(step, SETUP_TOTAL_STEPS)),
        completed,
        ...(completed ? { completedAt: new Date().toISOString() } : {}),
      },
    });
  });
}

export function isLogLevel(value: unknown): value is LogLevel {
  return value === "error" || value === "warn" || value === "info" || value === "debug";
}
