/**
 * storage/cdnAssetCache.ts
 *
 * stickershop / sticon CDN 画像のディスクキャッシュ。
 * ブラウザ → /cdn/line?... → ここ → CDN（初回のみ）
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { childLogger } from "../logger.js";
import { writeBinaryAtomic } from "./safeFile.js";

const log = childLogger("cdn-cache");

const ALLOWED_HOSTS = new Set([
  "stickershop.line-scdn.net",
  "shop.line-scdn.net",
  "static.line-scdn.net",
  "profile.line-scdn.net",
]);

const ICON_HOSTS = new Set(["profile.line-scdn.net"]);
const CDN_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_CDN_REDIRECTS = 3;

const _dir = dirname(fileURLToPath(import.meta.url));
const LEGACY_ROOT = join(_dir, "../../data/cdn-cache");
const CACHE_ROOT = process.env.VYLINE_CDN_CACHE_DIR ?? join(_dir, "../../storage/cache/cdn-cache");
const ICON_ROOT = process.env.VYLINE_ICON_CACHE_DIR ?? join(_dir, "../../storage/cache/icons");

try {
  if (!existsSync(CACHE_ROOT) && existsSync(LEGACY_ROOT)) {
    const { rename } = await import("node:fs/promises");
    await mkdir(dirname(CACHE_ROOT), { recursive: true });
    await rename(LEGACY_ROOT, CACHE_ROOT);
  }
  await mkdir(CACHE_ROOT, { recursive: true });
  await mkdir(ICON_ROOT, { recursive: true });
} catch {
  /* ignore */
}

const memory = new Map<string, { buf: Uint8Array; contentType: string; at: number }>();
const MEMORY_MAX = 80;
const MEMORY_MAX_BYTES = 32 * 1024 * 1024;
const MEMORY_TTL_MS = 30 * 60_000;
let memoryBytes = 0;
/** ディスクキャッシュの上限（超過時は古いものから間引く） */
const DISK_MAX_BYTES = Number(process.env.VYLINE_CDN_DISK_MAX_BYTES ?? 512 * 1024 * 1024);
const ICON_DISK_MAX_BYTES = Number(process.env.VYLINE_ICON_DISK_MAX_BYTES ?? 128 * 1024 * 1024);
let lastEvictAt = 0;

async function collectFiles(
  root: string,
): Promise<Array<{ path: string; size: number; mtimeMs: number }>> {
  const out: Array<{ path: string; size: number; mtimeMs: number }> = [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(root, e.name);
    if (e.isDirectory()) {
      out.push(...(await collectFiles(p)));
    } else {
      try {
        const st = await stat(p);
        out.push({ path: p, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        /* ignore files that disappear during the scan */
      }
    }
  }
  return out;
}

/** 書き込み後に最大1分に1回だけ走る、ディスクキャッシュの上限管理 */
async function evictDiskCacheIfNeeded(): Promise<void> {
  const now = Date.now();
  if (now - lastEvictAt < 60_000) return;
  lastEvictAt = now;
  for (const [root, cap] of [
    [CACHE_ROOT, DISK_MAX_BYTES],
    [ICON_ROOT, ICON_DISK_MAX_BYTES],
  ] as const) {
    try {
      const files = await collectFiles(root);
      let total = files.reduce((sum, f) => sum + f.size, 0);
      if (total <= cap) continue;
      const target = Math.floor(cap * 0.9);
      files.sort((a, b) => a.mtimeMs - b.mtimeMs);
      const { rm } = await import("node:fs/promises");
      for (const f of files) {
        if (total <= target) break;
        await rm(f.path, { force: true }).catch(() => undefined);
        total -= f.size;
      }
      log.info({ root, cap }, "cdn disk cache evicted to cap");
    } catch (err) {
      log.debug({ err, root }, "cdn disk evict failed");
    }
  }
}

/** CDN から取得するレスポンスの最大サイズ（不正/巨大レスポンスからの保護） */
const MAX_CDN_RESPONSE_BYTES = 10 * 1024 * 1024;

/** 同一 URL の同時リクエストを 1 回の CDN 取得にまとめる */
const inflight = new Map<string, Promise<{ buf: Uint8Array; contentType: string }>>();

function hashKey(url: string): string {
  return createHash("sha256").update(url).digest("hex");
}

/** CDN が 404 を返したことを表すエラー（キャッシュしない） */
export class CdnNotFoundError extends Error {
  constructor(url: string) {
    super(`cdn fetch 404: ${url}`);
    this.name = "CdnNotFoundError";
  }
}

/**
 * レスポンスボディを上限バイト数まで読み込む。
 * Content-Length が無い/偽っているレスポンスでも、ストリーム読み込み中に
 * 累積サイズを検査し、上限を超えたら読み込みを中断する。
 */
async function readBoundedBody(res: Response, maxBytes: number): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error(`cdn response too large: ${ab.byteLength} bytes`);
    }
    return new Uint8Array(ab);
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new Error(`cdn response exceeded ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  }

  const buf = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buf.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return buf;
}

function extFromContentType(ct: string, url: string): string {
  if (ct.includes("png")) return ".png";
  if (ct.includes("webp")) return ".webp";
  if (ct.includes("gif")) return ".gif";
  if (ct.includes("jpeg") || ct.includes("jpg")) return ".jpg";
  if (ct.includes("json")) return ".json";
  const m = /\.([a-z0-9]+)(?:\?|$)/i.exec(url);
  return m ? `.${m[1]!.toLowerCase()}` : ".bin";
}

function cacheRootForUrl(url: string): string {
  try {
    const u = new URL(url);
    if (ICON_HOSTS.has(u.hostname)) return ICON_ROOT;
  } catch {
    /* ignore */
  }
  return CACHE_ROOT;
}

export function isAllowedLineCdnUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== "443") return false;
    return ALLOWED_HOSTS.has(u.hostname.toLowerCase().replace(/\.$/, ""));
  } catch {
    return false;
  }
}

/** Follow only a short chain of redirects that remains on the CDN allowlist. */
async function fetchAllowedLineCdn(url: string): Promise<Response> {
  let currentUrl = url;
  for (let redirects = 0; ; redirects += 1) {
    if (!isAllowedLineCdnUrl(currentUrl)) throw new Error("cdn redirect target not allowed");
    const response = await fetch(currentUrl, {
      redirect: "manual",
      headers: {
        "user-agent": "Vyline/1.0",
        accept: "image/*,application/json,*/*",
      },
    });
    if (!CDN_REDIRECT_STATUSES.has(response.status)) return response;
    const location = response.headers.get("location");
    if (!location || redirects >= MAX_CDN_REDIRECTS) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("cdn redirect rejected");
    }
    let nextUrl: string;
    try {
      nextUrl = new URL(location, currentUrl).toString();
    } catch {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("cdn redirect rejected");
    }
    await response.body?.cancel().catch(() => undefined);
    if (!isAllowedLineCdnUrl(nextUrl)) throw new Error("cdn redirect target not allowed");
    currentUrl = nextUrl;
  }
}

function diskPath(url: string, contentType?: string): string {
  const root = cacheRootForUrl(url);
  const h = hashKey(url);
  const ext = contentType ? extFromContentType(contentType, url) : "";
  return join(root, h.slice(0, 2), `${h}${ext || ""}`);
}

async function readDisk(url: string): Promise<{ buf: Uint8Array; contentType: string } | null> {
  const h = hashKey(url);
  const root = cacheRootForUrl(url);
  const dir = join(root, h.slice(0, 2));
  try {
    const files = await readdir(dir);
    const hit = files.find((f) => f.startsWith(h));
    if (!hit) return null;
    const buf = await readFile(join(dir, hit));
    const ext = hit.includes(".") ? hit.slice(hit.lastIndexOf(".")) : "";
    const contentType =
      ext === ".png"
        ? "image/png"
        : ext === ".webp"
          ? "image/webp"
          : ext === ".gif"
            ? "image/gif"
            : ext === ".jpg" || ext === ".jpeg"
              ? "image/jpeg"
              : ext === ".json"
                ? "application/json"
                : "application/octet-stream";
    return { buf: new Uint8Array(buf), contentType };
  } catch {
    return null;
  }
}

async function writeDisk(url: string, buf: Uint8Array, contentType: string): Promise<void> {
  const path = diskPath(url, contentType);
  // 書き込み途中のファイルを読み側が掴むと画像が壊れるため、tmp + rename で原子的に置く。
  await writeBinaryAtomic(path, buf);
  void evictDiskCacheIfNeeded();
}

function remember(url: string, buf: Uint8Array, contentType: string): void {
  if (buf.byteLength > MEMORY_MAX_BYTES) return;
  const previous = memory.get(url);
  if (previous) memoryBytes -= previous.buf.byteLength;
  memory.delete(url);
  while (memory.size >= MEMORY_MAX || memoryBytes + buf.byteLength > MEMORY_MAX_BYTES) {
    const oldest = [...memory.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (!oldest) break;
    memoryBytes -= oldest[1].buf.byteLength;
    memory.delete(oldest[0]);
  }
  memory.set(url, { buf, contentType, at: Date.now() });
  memoryBytes += buf.byteLength;
}

/**
 * CDN URL を取得（メモリ → ディスク → ネットワーク）。
 * 戻り値はキャッシュ済みバッファ。
 */
export async function getCachedLineCdn(
  url: string,
): Promise<{ buf: Uint8Array; contentType: string; fromCache: boolean }> {
  if (!isAllowedLineCdnUrl(url)) {
    throw new Error("cdn host not allowed");
  }

  const mem = memory.get(url);
  if (mem && Date.now() - mem.at < MEMORY_TTL_MS) {
    mem.at = Date.now();
    return { buf: mem.buf, contentType: mem.contentType, fromCache: true };
  }

  const disk = await readDisk(url);
  if (disk) {
    remember(url, disk.buf, disk.contentType);
    return { ...disk, fromCache: true };
  }

  // 同時リクエストの場合は 1 回のネットワーク取得にまとめる
  const existing = inflight.get(url);
  if (existing) {
    const net = await existing;
    remember(url, net.buf, net.contentType);
    return { ...net, fromCache: false };
  }

  const netPromise = (async () => {
    const res = await fetchAllowedLineCdn(url);
    if (res.status === 404) {
      throw new CdnNotFoundError(url);
    }
    if (!res.ok) {
      throw new Error(`cdn fetch ${res.status}`);
    }
    const contentType = res.headers.get("content-type") ?? "application/octet-stream";

    const declaredLength = Number(res.headers.get("content-length") ?? "0");
    if (declaredLength > MAX_CDN_RESPONSE_BYTES) {
      throw new Error(`cdn response too large: ${declaredLength} bytes`);
    }

    const buf = await readBoundedBody(res, MAX_CDN_RESPONSE_BYTES);
    return { buf, contentType };
  })();
  inflight.set(url, netPromise);
  try {
    const net = await netPromise;
    remember(url, net.buf, net.contentType);
    void writeDisk(url, net.buf, net.contentType).catch((err) => {
      log.debug({ err, url }, "cdn disk write failed");
    });
    return { buf: net.buf, contentType: net.contentType, fromCache: false };
  } finally {
    inflight.delete(url);
  }
}

export async function ensureCdnCacheDir(): Promise<void> {
  await mkdir(CACHE_ROOT, { recursive: true });
  try {
    await stat(CACHE_ROOT);
  } catch {
    /* ignore */
  }
}

export async function clearCdnCache(): Promise<number> {
  memory.clear();
  memoryBytes = 0;
  return clearDir(CACHE_ROOT);
}

export async function clearIconCache(): Promise<number> {
  // ディスクだけ消すとメモリに残ったアイコンが最大30分返され続けるため、両方消す。
  for (const [url, entry] of memory) {
    try {
      if (ICON_HOSTS.has(new URL(url).hostname)) {
        memoryBytes -= entry.buf.byteLength;
        memory.delete(url);
      }
    } catch {
      /* ignore malformed keys */
    }
  }
  return clearDir(ICON_ROOT);
}

async function clearDir(root: string): Promise<number> {
  let removed = 0;
  try {
    const { readdir, rm } = await import("node:fs/promises");
    await mkdir(root, { recursive: true });
    const entries = await readdir(root, { withFileTypes: true });
    for (const e of entries) {
      const p = join(root, e.name);
      if (e.isDirectory()) {
        const files = await readdir(p);
        for (const f of files) {
          await rm(join(p, f), { force: true });
          removed++;
        }
      } else {
        await rm(p, { force: true });
        removed++;
      }
    }
    const { logger } = await import("../logger.js");
    logger.info({ removed, root }, "cdn dir cleared");
  } catch (err) {
    log.debug({ err, root }, "cdn dir clear failed");
  }
  return removed;
}
