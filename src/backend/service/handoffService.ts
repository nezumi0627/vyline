import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  HANDOFF_FORMAT,
  HANDOFF_VERSION,
  type HandoffManifest,
  type Platform,
} from "@vyline/types";
import { accountFile, accountDir } from "../storage/accountDirs.js";
import { safePathComponent, writeJsonAtomic } from "../storage/safeFile.js";
import { zipEntries } from "../storage/zip.js";
import { loadAccountSettings, withAccountSettingsWrite } from "./accountSettingsService.js";
import { anonymousId } from "./redaction.js";
import { getDataDir } from "../storage/dataDir.js";

const MAX_ARCHIVE_BYTES = 5 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 5 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 16;
// Resolve per call: tests re-point VYLINE_DATA_DIR after module evaluation.
const dataDir = () => getDataDir();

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
  const settings = Buffer.from(JSON.stringify(await loadAccountSettings(mid), null, 2));
  const files = [{ path: "settings.json", data: settings }];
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
  const incoming = (await settingsFile.json()) as Record<string, unknown>;
  return withAccountSettingsWrite(mid, async () => {
    const current = await loadAccountSettings(mid);
    const next = mode === "merge" ? { ...current, ...incoming } : incoming;
    const dir = accountDir(mid);
    await mkdir(dir, { recursive: true });
    const backup = join(
      dataDir(),
      "accounts",
      `${safePathComponent(mid)}.handoff-backup-${Date.now()}`,
    );
    const currentPath = accountFile(mid, "settings.json");
    if (existsSync(currentPath)) await rename(currentPath, backup);
    try {
      await writeJsonAtomic(currentPath, next);
    } catch (error) {
      if (existsSync(backup)) await rename(backup, currentPath).catch(() => undefined);
      throw error;
    }
    await rm(backup, { force: true }).catch(() => undefined);
    await writeFile(
      accountFile(mid, "handoff.json"),
      JSON.stringify({ handoffId: manifest.handoffId, importedAt: new Date().toISOString() }),
    );
    return { manifest, imported: ["settings.json"] };
  });
}
