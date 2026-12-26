export const HANDOFF_FORMAT = "vyline-handoff" as const;
export const HANDOFF_VERSION = 1 as const;
export type Platform = "desktop" | "web";
export type LogLevel = "error" | "warn" | "info" | "debug";

export type {
  AccountSettings,
  AccountSettingsPatch,
} from "../backend/service/accountSettingsSchema.js";
export type { ChatPreferences, Preferences } from "../backend/service/preferencesSchema.js";

export interface HandoffManifest {
  format: typeof HANDOFF_FORMAT;
  version: typeof HANDOFF_VERSION;
  handoffId: string;
  source: { platform: Platform; appVersion: string; schemaVersion: number };
  createdAt: string;
  account: { midHash: string };
  files: Array<{ path: string; sha256: string; size: number }>;
  encryption: { mode: "none" | "password" | "os-keychain" };
}

export interface DebugContext {
  appVersion: string;
  buildNumber: string;
  platform: Platform;
  runtime: string;
  os: string;
  error?: { name: string; message: string; stack?: string };
  http?: { status: number; method: string; route: string };
  connection?: { state: string; latencyMs?: number };
  performance?: { memoryMb?: number; cpuPercent?: number; durationMs?: number };
  account?: { count: number; midHash?: string };
  screen?: string;
}
