// 新プラグイン基盤: zip インストール台帳・整合性検証・ローダ・配信。
//
// 設計 (docs/developers/plugin-system.md):
// - プラグインは zip (manifest.json + TS/JS エントリ) で配布する。
// - sha256 はマニフェストの自己申告を信用せず、インストール時に zip 実物から
//   バックエンドが計測して台帳 (data/plugins/installs.json) に記録する。
// - 実行は同一プロセス import + 例外隔離 + タイムアウト。「信頼できる
//   プラグインのみ」インストールする前提で、権限は context の capability で制限する。
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { unzipSync } from "fflate";
import {
  validateManifest,
  type NormalizedPluginManifest,
  type PluginMessage,
  type VylinePlugin,
} from "@vyline-dev/plugin-sdk";
import { childLogger } from "../logger.js";

const log = childLogger("pluginPlatform");

const PLUGINS_ROOT = join(process.cwd(), "data", "plugins");
const LEDGER_PATH = join(PLUGINS_ROOT, "installs.json");
export const MAX_ZIP_BYTES = 20 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 500;
const LIFECYCLE_TIMEOUT_MS = 15_000;

export interface InstalledPluginRecord {
  id: string;
  manifest: NormalizedPluginManifest;
  /** バックエンドが zip 実物から計測した sha256 (16 進) */
  sha256: string;
  installedAt: number;
  enabled: boolean;
}

type Ledger = { plugins: Record<string, InstalledPluginRecord> };

let ledgerCache: Ledger | null = null;

async function loadLedger(): Promise<Ledger> {
  if (ledgerCache) return ledgerCache;
  // ID で引くので、継承したプロパティを返さないようプロトタイプを持たせない。
  const plugins: Ledger["plugins"] = Object.create(null);
  try {
    const parsed = JSON.parse(await readFile(LEDGER_PATH, "utf8")) as Ledger;
    Object.assign(plugins, parsed.plugins);
  } catch {
    // 台帳が無いか壊れているときは空で始める
  }
  ledgerCache = { plugins };
  return ledgerCache;
}

async function saveLedger(): Promise<void> {
  const ledger = await loadLedger();
  await mkdir(PLUGINS_ROOT, { recursive: true });
  const temporary = `${LEDGER_PATH}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  await rename(temporary, LEDGER_PATH);
}

function pluginDir(id: string): string {
  return join(PLUGINS_ROOT, id);
}

/** 展開先はバージョン (ZIP の sha256) ごとに分ける。同一パスだと ESM の
 * モジュールキャッシュにより、更新しても相対インポート先の旧版が残るため。 */
function pluginFilesDir(id: string, sha256: string): string {
  return join(pluginDir(id), "versions", sha256.slice(0, 12), "files");
}

// プラグイン単位の直列化: 有効化・無効化・削除・インストールの競合を防ぐ。
// 起動時の有効化が進行中に無効化・削除されても、操作は順番に処理され、
// 進行中の有効化が後から復活することはない。
const pluginOpChains = new Map<string, Promise<unknown>>();

function serializePluginOp<T>(id: string, task: () => Promise<T>): Promise<T> {
  const previous = pluginOpChains.get(id) ?? Promise.resolve();
  const run = previous.then(task, task);
  pluginOpChains.set(
    id,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

function safeJoin(base: string, relative: string): string | null {
  const target = resolve(base, relative);
  return target === base || target.startsWith(base + sep) ? target : null;
}

export async function listInstalledPlugins(): Promise<InstalledPluginRecord[]> {
  const ledger = await loadLedger();
  return Object.values(ledger.plugins).sort((a, b) => a.installedAt - b.installedAt);
}

export async function getInstalledPlugin(id: string): Promise<InstalledPluginRecord | null> {
  const ledger = await loadLedger();
  return ledger.plugins[id] ?? null;
}

/** ZIP のセントラルディレクトリから申告上のファイル数と展開後サイズを先に読む。 */
function declaredZipContents(zipBytes: Uint8Array): { files: number; totalBytes: number } {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  let eocd = -1;
  const floor = Math.max(0, zipBytes.length - 22 - 0xffff);
  for (let i = zipBytes.length - 22; i >= floor; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("invalid zip archive");
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  let files = 0;
  let totalBytes = 0;
  for (let n = 0; n < count; n++) {
    if (offset + 46 > zipBytes.length || view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error("invalid zip archive");
    }
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const name = new TextDecoder().decode(zipBytes.subarray(offset + 46, offset + 46 + nameLength));
    if (!name.endsWith("/")) {
      files += 1;
      // ZIP64 の番兵値は予算超過として扱い、巨大な展開を未然に断つ。
      totalBytes += size === 0xffffffff ? MAX_EXTRACTED_BYTES + 1 : size;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return { files, totalBytes };
}

export async function installPluginFromZip(zipBytes: Uint8Array): Promise<InstalledPluginRecord> {
  if (zipBytes.length === 0) throw new Error("empty zip");
  if (zipBytes.length > MAX_ZIP_BYTES) throw new Error("plugin zip is too large (max 20MB)");
  // 展開前に申告サイズで予算を判定し、ZIP 爆弾でメモリを枯渇させない。
  const declared = declaredZipContents(zipBytes);
  if (declared.files > MAX_FILES) throw new Error("too many files in zip");
  if (declared.totalBytes > MAX_EXTRACTED_BYTES) {
    throw new Error("extracted plugin is too large (max 50MB)");
  }
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zipBytes);
  } catch {
    throw new Error("invalid zip archive");
  }
  const manifestBytes = files["manifest.json"];
  if (!manifestBytes) throw new Error("manifest.json not found at the zip root");
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch {
    throw new Error("manifest.json is not valid JSON");
  }
  const validation = validateManifest(manifestJson);
  if (!validation.ok) throw new Error(`invalid manifest: ${validation.errors.join("; ")}`);
  const manifest = validation.manifest;
  if (!files[manifest.main]) throw new Error(`entry file not found in zip: ${manifest.main}`);

  const names = Object.keys(files).filter((name) => !name.endsWith("/"));
  if (names.length > MAX_FILES) throw new Error("too many files in zip");
  let totalBytes = 0;
  for (const name of names) {
    if (name.includes("\\") || name.startsWith("/")) throw new Error(`unsafe path in zip: ${name}`);
    totalBytes += files[name]!.length;
    if (totalBytes > MAX_EXTRACTED_BYTES)
      throw new Error("extracted plugin is too large (max 50MB)");
  }

  const sha256 = createHash("sha256").update(zipBytes).digest("hex");
  // ここから先 (停止・差し替え・台帳保存) はプラグイン単位で直列化する。
  return serializePluginOp(manifest.id, async () => {
    const dir = pluginDir(manifest.id);
    const ledger = await loadLedger();
    const previous = ledger.plugins[manifest.id];
    // 展開と検証がすべて成功するまで旧版には触らない (失敗時に旧版を失わない)。
    // ステージングは更新ごとに一意な名前で、重複した更新同士が干渉しない。
    const staging = join(PLUGINS_ROOT, `.staging-${manifest.id}-${randomUUID().slice(0, 8)}`);
    const stagingFiles = join(staging, "files");
    await mkdir(stagingFiles, { recursive: true });
    try {
      await writeFile(join(staging, "plugin.zip"), zipBytes);
      for (const name of names) {
        const target = safeJoin(stagingFiles, name);
        if (!target) throw new Error(`unsafe path in zip: ${name}`);
        await mkdir(join(target, ".."), { recursive: true });
        await writeFile(target, files[name]!);
      }
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    // 旧版が稼働中なら止めてから差し替える (更新後も旧版が動き続けない)。
    if (active.has(manifest.id)) await deactivatePluginLocked(manifest.id);
    const versionDir = join(dir, "versions", sha256.slice(0, 12));
    await mkdir(versionDir, { recursive: true });
    await rm(join(versionDir, "files"), { recursive: true, force: true });
    await rename(stagingFiles, join(versionDir, "files"));
    await rename(join(staging, "plugin.zip"), join(dir, "plugin.zip"));
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    // 旧バージョンの展開先は掃除する (設定ファイルは <id> 直下で対象外)。
    for (const entry of await readdir(join(dir, "versions")).catch(() => [] as string[])) {
      if (entry !== sha256.slice(0, 12)) {
        await rm(join(dir, "versions", entry), { recursive: true, force: true }).catch(
          () => undefined,
        );
      }
    }
    const record: InstalledPluginRecord = {
      id: manifest.id,
      manifest,
      sha256,
      installedAt: Date.now(),
      enabled: previous?.enabled ?? true,
    };
    ledger.plugins[manifest.id] = record;
    await saveLedger();
    log.info({ pluginId: manifest.id, version: manifest.version, sha256 }, "plugin installed");
    return record;
  });
}

export async function setPluginEnabled(
  id: string,
  enabled: boolean,
): Promise<InstalledPluginRecord> {
  return serializePluginOp(id, async () => {
    const ledger = await loadLedger();
    const record = ledger.plugins[id];
    if (!record) throw new Error(`plugin not installed: ${id}`);
    record.enabled = enabled;
    await saveLedger();
    return record;
  });
}

export async function removeInstalledPlugin(id: string): Promise<void> {
  return serializePluginOp(id, async () => {
    const ledger = await loadLedger();
    if (!ledger.plugins[id]) throw new Error(`plugin not installed: ${id}`);
    delete ledger.plugins[id];
    await saveLedger();
    await rm(pluginDir(id), { recursive: true, force: true });
  });
}

/** 保管した zip を台帳の sha256 と、展開済みのファイルを zip の中身と照合する。 */
async function verifyPluginIntegrity(record: InstalledPluginRecord): Promise<boolean> {
  try {
    const zip = await readFile(join(pluginDir(record.id), "plugin.zip"));
    if (createHash("sha256").update(zip).digest("hex") !== record.sha256) return false;
    const filesDir = pluginFilesDir(record.id, record.sha256);
    for (const [name, expected] of Object.entries(unzipSync(zip))) {
      if (name.endsWith("/")) continue;
      const target = safeJoin(filesDir, name);
      if (!target || !(await readFile(target)).equals(expected)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

// --- プラグイン専用 settings (data/plugins/<id>/settings.json) ---

async function readPluginSettings(id: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await readFile(join(pluginDir(id), "settings.json"), "utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    return {};
  }
}

async function writePluginSettings(id: string, settings: Record<string, unknown>): Promise<void> {
  await mkdir(pluginDir(id), { recursive: true });
  await writeFile(
    join(pluginDir(id), "settings.json"),
    `${JSON.stringify(settings, null, 2)}\n`,
    "utf8",
  );
}

// --- ローダ ---

type MessageHandler = (message: PluginMessage, accountId: string) => void | Promise<void>;

interface ActivePlugin {
  record: InstalledPluginRecord;
  plugin: VylinePlugin;
  handlers: MessageHandler[];
}

const active = new Map<string, ActivePlugin>();

export function isPluginActive(id: string): boolean {
  return active.has(id);
}

function withLifecycleTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out`)), LIFECYCLE_TIMEOUT_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function activatePlugin(id: string): Promise<void> {
  return serializePluginOp(id, () => activatePluginLocked(id));
}

async function activatePluginLocked(id: string): Promise<void> {
  if (active.has(id)) return;
  const record = await getInstalledPlugin(id);
  if (!record) throw new Error(`plugin not installed: ${id}`);
  if (!(await verifyPluginIntegrity(record))) {
    throw new Error(`plugin integrity check failed: ${id}`);
  }
  const entryPath = safeJoin(pluginFilesDir(id, record.sha256), record.manifest.main);
  if (!entryPath) throw new Error(`invalid entry path: ${record.manifest.main}`);
  const moduleUrl = pathToFileURL(entryPath).href;
  const loaded = (await withLifecycleTimeout(import(moduleUrl), `plugin import ${id}`)) as {
    default?: unknown;
    plugin?: unknown;
  };
  const candidate = (loaded.default ?? loaded.plugin) as VylinePlugin | undefined;
  if (!candidate || typeof candidate.activate !== "function") {
    throw new Error(`plugin ${id} does not export a plugin with activate()`);
  }
  const handlers: MessageHandler[] = [];
  const permissions = record.manifest.permissions;
  const pluginLog = childLogger(`plugin:${id}`);
  const ctx = {
    pluginId: id,
    log: (message: string, fields?: Record<string, unknown>) =>
      pluginLog.info(fields ?? {}, message),
    onMessage: (handler: MessageHandler) => {
      if (!permissions.includes("messages:read")) {
        throw new Error(`plugin ${id} lacks the messages:read permission`);
      }
      handlers.push(handler);
    },
    settings: {
      get: async (key: string) => {
        if (!permissions.includes("settings:read")) {
          throw new Error(`plugin ${id} lacks the settings:read permission`);
        }
        return (await readPluginSettings(id))[key];
      },
      set: async (key: string, value: unknown) => {
        if (!permissions.includes("settings:write")) {
          throw new Error(`plugin ${id} lacks the settings:write permission`);
        }
        const settings = await readPluginSettings(id);
        settings[key] = value;
        await writePluginSettings(id, settings);
      },
    },
  };
  await withLifecycleTimeout(Promise.resolve(candidate.activate(ctx)), `plugin activate ${id}`);
  // 有効化の進行中に無効化・削除されていたら、登録せずに後片付けする。
  const fresh = await getInstalledPlugin(id);
  if (!fresh || !fresh.enabled) {
    try {
      if (candidate.deactivate) {
        await withLifecycleTimeout(
          Promise.resolve(candidate.deactivate()),
          `plugin deactivate ${id}`,
        );
      }
    } catch {
      /* ignore */
    }
    return;
  }
  active.set(id, { record: fresh, plugin: candidate, handlers });
  log.info({ pluginId: id }, "plugin activated");
}

export function deactivatePlugin(id: string): Promise<void> {
  return serializePluginOp(id, () => deactivatePluginLocked(id));
}

async function deactivatePluginLocked(id: string): Promise<void> {
  const entry = active.get(id);
  if (!entry) return;
  active.delete(id);
  try {
    if (entry.plugin.deactivate) {
      await withLifecycleTimeout(
        Promise.resolve(entry.plugin.deactivate()),
        `plugin deactivate ${id}`,
      );
    }
  } catch (error) {
    log.warn({ pluginId: id, error }, "plugin deactivation failed (isolated)");
  }
}

export async function initPlugins(): Promise<void> {
  const records = await listInstalledPlugins();
  for (const record of records) {
    // 一覧取得の後に無効化・削除されていたら起動しない (状態は都度読み直す)。
    const fresh = await getInstalledPlugin(record.id);
    if (!fresh?.enabled) continue;
    try {
      await activatePlugin(record.id);
    } catch (error) {
      log.warn({ pluginId: record.id, error }, "plugin activation failed at startup (isolated)");
    }
  }
}

/** 受信メッセージを有効なプラグインへ配信する（ハンドラごとにエラー隔離） */
export function dispatchInstalledPluginMessage(accountId: string, message: PluginMessage): void {
  for (const entry of active.values()) {
    for (const handler of entry.handlers) {
      try {
        const result = handler(message, accountId);
        if (result && typeof result.then === "function") {
          void result.catch((error: unknown) => {
            log.warn({ pluginId: entry.record.id, error }, "plugin message handler failed");
          });
        }
      } catch (error) {
        log.warn({ pluginId: entry.record.id, error }, "plugin message handler failed");
      }
    }
  }
}
