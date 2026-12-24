// @vyline-dev/plugin-sdk — Vyline プラグインの公開型とマニフェスト検証。
//
// プラグインは zip で配布され、manifest.json (このファイルの PluginManifest)
// とエントリファイル (TypeScript / JavaScript) を含む。実行は Vyline
// バックエンドと同一プロセスで行われるため、インストールは「信頼できる
// プラグインのみ」が前提。権限は capability 方式で、宣言した権限に対応する
// API だけが PluginContext に現れる。

export const PLUGIN_PERMISSIONS = ["messages:read", "settings:read", "settings:write"] as const;
export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

export interface PluginAuthor {
  name: string;
  url?: string;
}

export interface PluginManifest {
  /** 一意な ID (小文字英数と . _ - 、2〜64 文字) */
  id: string;
  name: string;
  /** semver (例: 1.0.0) */
  version: string;
  description?: string;
  author?: PluginAuthor;
  /** ISO 8601 の作成日 (例: 2026-12-02) */
  createdAt?: string;
  license?: string;
  /** エントリファイル。既定は "index.ts" */
  main?: string;
  engines?: { vyline?: string };
  permissions?: PluginPermission[];
}

export interface NormalizedPluginManifest extends PluginManifest {
  main: string;
  permissions: PluginPermission[];
}

export interface PluginMessage {
  id: string;
  chatId: string;
  authorId: string;
  text: string | null;
  contentType: string;
  createdAt: number;
}

export interface PluginSettingsStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

export interface PluginContext {
  pluginId: string;
  log(message: string, fields?: Record<string, unknown>): void;
  /** permissions に "messages:read" がある場合だけ使える。 */
  onMessage(handler: (message: PluginMessage, accountId: string) => void | Promise<void>): void;
  /** "settings:read" / "settings:write" の宣言に応じて get / set が有効になる。 */
  settings: PluginSettingsStore;
}

export interface VylinePlugin {
  activate(ctx: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}

export function definePlugin(plugin: VylinePlugin): VylinePlugin {
  return plugin;
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export function normalizeAuthor(author: unknown): PluginAuthor | undefined {
  if (typeof author === "string" && author.trim()) return { name: author.trim() };
  if (author && typeof author === "object") {
    const record = author as Record<string, unknown>;
    if (typeof record.name === "string" && record.name.trim()) {
      return {
        name: record.name.trim(),
        ...(typeof record.url === "string" && record.url.trim() ? { url: record.url.trim() } : {}),
      };
    }
  }
  return undefined;
}

export type ManifestValidation =
  { ok: true; manifest: NormalizedPluginManifest } | { ok: false; errors: string[] };

export function validateManifest(input: unknown): ManifestValidation {
  const errors: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["manifest.json must be a JSON object"] };
  }
  const raw = input as Record<string, unknown>;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!ID_PATTERN.test(id)) errors.push("id must match ^[a-z0-9][a-z0-9._-]{1,63}$");
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) errors.push("name is required");
  const version = typeof raw.version === "string" ? raw.version.trim() : "";
  if (!VERSION_PATTERN.test(version)) errors.push("version must be semver (e.g. 1.0.0)");
  const main =
    typeof raw.main === "string" && raw.main.trim()
      ? raw.main.trim().replace(/^\.\//, "")
      : "index.ts";
  if (main.includes("..") || main.startsWith("/") || main.includes("\\")) {
    errors.push("main must be a relative path inside the package");
  }
  const permissions: PluginPermission[] = [];
  if (raw.permissions !== undefined) {
    if (!Array.isArray(raw.permissions)) {
      errors.push("permissions must be an array");
    } else {
      for (const permission of raw.permissions) {
        if ((PLUGIN_PERMISSIONS as readonly string[]).includes(String(permission))) {
          const value = permission as PluginPermission;
          if (!permissions.includes(value)) permissions.push(value);
        } else {
          errors.push(`unknown permission: ${String(permission)}`);
        }
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  const author = normalizeAuthor(raw.author);
  const manifest: NormalizedPluginManifest = {
    id,
    name,
    version,
    ...(typeof raw.description === "string" && raw.description.trim()
      ? { description: raw.description.trim() }
      : {}),
    ...(author ? { author } : {}),
    ...(typeof raw.createdAt === "string" && raw.createdAt.trim()
      ? { createdAt: raw.createdAt.trim() }
      : {}),
    ...(typeof raw.license === "string" && raw.license.trim()
      ? { license: raw.license.trim() }
      : {}),
    main,
    ...(raw.engines && typeof raw.engines === "object"
      ? { engines: raw.engines as { vyline?: string } }
      : {}),
    permissions,
  };
  return { ok: true, manifest };
}
