import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import {
  HANDOFF_FORMAT,
  HANDOFF_VERSION,
  type HandoffManifest,
  type Platform,
} from "@vyline/types";
import { accountFile, accountDir } from "../storage/accountDirs.js";
import { deleteAccountItems, readAccountItems } from "../storage/accountSettingsStore.js";
import { sqlite } from "../storage/sqlite.js";
import { zipEntries } from "../storage/zip.js";
import { importAccountSettings, loadAccountSettings } from "./accountSettingsService.js";
import { ChatImage, StoredPreferencesSchema } from "./preferencesSchema.js";
import {
  loadChatImage,
  loadPreferences,
  preferenceItems,
  saveChatImage,
  savePreferences,
} from "./preferencesService.js";
import { anonymousId } from "./redaction.js";

// 背景画像 (data URL、14 MB まで) が入る大きさ。
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 20 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 16;

function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function platform(value: unknown): Platform {
  return value === "web" ? "web" : "desktop";
}

interface ParsedHandoff {
  manifest: HandoffManifest;
  entries: Map<string, File>;
}

async function parseHandoff(archiveBase64: string): Promise<ParsedHandoff> {
  if (!archiveBase64 || archiveBase64.length > Math.ceil(MAX_ARCHIVE_BYTES * 1.4))
    throw new Error("handoff archive is too large");
  const archive = Buffer.from(archiveBase64, "base64");
  if (archive.byteLength === 0 || archive.byteLength > MAX_ARCHIVE_BYTES)
    throw new Error("handoff archive is too large");
  let extractedBytes = 0;
  let entryCount = 0;
  for await (const file of zipEntries(new Blob([archive]))) {
    entryCount++;
    if (!/^[-a-zA-Z0-9_.]+$/.test(file.name) || file.name.includes("..")) {
      throw new Error("unsafe handoff path");
    }
    extractedBytes += file.size;
    if (entryCount > MAX_ARCHIVE_ENTRIES || extractedBytes > MAX_EXTRACTED_BYTES) {
      throw new Error("handoff archive expands beyond safe limits");
    }
  }
  // 目次と違う大きさの中身は Bun.Archive が断る。
  const entries = await new Bun.Archive(archive, { format: "zip" }).files();
  const manifestFile = entries.get("manifest.json");
  if (!manifestFile) throw new Error("manifest.json is required");
  const manifest = (await manifestFile.json()) as HandoffManifest;
  if (manifest.format !== HANDOFF_FORMAT || manifest.version !== HANDOFF_VERSION)
    throw new Error("unsupported handoff format");
  if (
    !manifest.handoffId ||
    !manifest.account?.midHash ||
    !Array.isArray(manifest.files) ||
    manifest.encryption?.mode !== "none"
  )
    throw new Error("invalid handoff manifest");
  for (const file of manifest.files) {
    if (!/^[-a-zA-Z0-9_.]+$/.test(file.path) || file.path.includes(".."))
      throw new Error("unsafe handoff path");
    const data = await entries.get(file.path)?.bytes();
    if (!data || data.byteLength !== file.size || sha256(data) !== file.sha256)
      throw new Error(`handoff integrity check failed: ${file.path}`);
  }
  return { manifest, entries };
}

export async function inspectHandoff(
  mid: string,
  archiveBase64: string,
): Promise<{ manifest: HandoffManifest; files: string[]; matchesCurrentAccount: boolean }> {
  const { manifest } = await parseHandoff(archiveBase64);
  return {
    manifest,
    files: manifest.files.map((file) => file.path),
    matchesCurrentAccount: manifest.account.midHash === anonymousId(mid),
  };
}

export async function exportHandoff(
  mid: string,
  sourcePlatform: unknown = "desktop",
): Promise<{ filename: string; archiveBase64: string; manifest: HandoffManifest }> {
  const { image } = loadChatImage(mid);
  // 前の版は settings.json だけを読み、ほかのファイルは無視する。
  const files = Object.entries({
    "settings.json": await loadAccountSettings(mid),
    "preferences.json": loadPreferences(mid),
    ...(image ? { "chat-image.json": image } : {}),
  }).map(([path, value]) => ({ path, data: Buffer.from(JSON.stringify(value, null, 2)) }));
  const manifest: HandoffManifest = {
    format: HANDOFF_FORMAT,
    version: HANDOFF_VERSION,
    handoffId: randomUUID(),
    source: {
      platform: platform(sourcePlatform),
      appVersion: process.env.npm_package_version ?? "dev",
      schemaVersion: 1,
    },
    createdAt: new Date().toISOString(),
    account: { midHash: anonymousId(mid) },
    files: files.map(({ path, data }) => ({ path, sha256: sha256(data), size: data.byteLength })),
    encryption: { mode: "none" },
  };
  const archive = await new Bun.Archive(
    {
      "manifest.json": JSON.stringify(manifest, null, 2),
      ...Object.fromEntries(files.map(({ path, data }) => [path, data])),
    },
    { format: "zip" },
  ).bytes();
  if (archive.byteLength > MAX_ARCHIVE_BYTES) throw new Error("handoff archive is too large");
  return {
    filename: `${manifest.handoffId}.zip`,
    archiveBase64: Buffer.from(archive).toString("base64"),
    manifest,
  };
}

export async function importHandoff(
  mid: string,
  archiveBase64: string,
  mode: "overwrite" | "merge" | "cancel" = "cancel",
): Promise<{ manifest: HandoffManifest; imported: string[] }> {
  if (mode === "cancel") throw new Error("import cancelled");
  const { manifest, entries } = await parseHandoff(archiveBase64);
  if (manifest.account.midHash !== anonymousId(mid)) throw new Error("handoff account mismatch");
  const settingsFile = entries.get("settings.json");
  if (!settingsFile) throw new Error("settings.json is required");
  const settings: unknown = await settingsFile.json();
  const stored = async (path: string) =>
    manifest.files.some((file) => file.path === path) ? entries.get(path)?.json() : undefined;
  const preferences: unknown = await stored("preferences.json");
  const image = ChatImage.safeParse(await stored("chat-image.json"));
  sqlite
    .transaction(() => {
      importAccountSettings(mid, settings, mode === "merge");
      // 前の版の ZIP には画面の設定が無い。今の設定を残す。
      if (preferences === undefined) return;
      const next = StoredPreferencesSchema.parse(preferences);
      if (mode === "overwrite") {
        const items = preferenceItems(next);
        // 既読を送らない設定は、ZIP に無くても消さない。消すと、相手に既読が付く。
        deleteAccountItems(
          mid,
          Object.keys(readAccountItems(mid, "")).filter(
            (key) =>
              !key.startsWith("account:") &&
              !(key in items) &&
              key !== "readReceipts" &&
              !key.endsWith(":readDisabled"),
          ),
        );
      }
      savePreferences(mid, next);
      if (image.success) saveChatImage(mid, image.data);
    })
    .immediate();
  await mkdir(accountDir(mid), { recursive: true });
  await writeFile(
    accountFile(mid, "handoff.json"),
    JSON.stringify({ handoffId: manifest.handoffId, importedAt: new Date().toISOString() }),
  );
  return { manifest, imported: manifest.files.map((file) => file.path) };
}
