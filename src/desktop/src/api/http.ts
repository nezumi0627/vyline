/**
 * api/http.ts — backend への HTTP トランスポート層。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 * サブデバイス認証ヘッダ・cookie・JSON/バイナリ送受信を担う。
 */

import type { Hono } from "hono";
import { hc, type ClientResponse } from "hono/client";

export const BASE = "/api";
const SUBDEVICE_INSTALLATION_ID_KEY = "vyline:subdevice-installation-id";
const INSTALLATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 通話録音の分割送信など、開始時点の認証情報を固定するためのfetch。 */
export function captureBackendFetch() {
  const hasLocalStorage = typeof localStorage !== "undefined";
  const token = hasLocalStorage ? localStorage.getItem("vyline:subdevice-session") : null;
  const installationId = getSubdeviceInstallationId();
  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (installationId) headers.set("X-Vyline-Installation-Id", installationId);
  return (path: string, init: RequestInit = {}) => {
    const merged = new Headers(init.headers);
    headers.forEach((value, key) => {
      if (!merged.has(key)) merged.set(key, value);
    });
    return fetch(`${BASE}${path}`, {
      ...init,
      headers: merged,
      // Keep same-origin cookies as a fallback for the desktop's local
      // session, even when the subdevice bearer token is absent.
      credentials: "same-origin",
    });
  };
}

function getSubdeviceInstallationId(): string | null {
  if (typeof localStorage === "undefined" || typeof crypto?.randomUUID !== "function") return null;
  const existing = localStorage.getItem(SUBDEVICE_INSTALLATION_ID_KEY);
  if (existing && INSTALLATION_ID_RE.test(existing)) return existing;
  const created = crypto.randomUUID();
  localStorage.setItem(SUBDEVICE_INSTALLATION_ID_KEY, created);
  return created;
}

/** Backend connectivity failures are reported at the initiating UI action. */
function isBackendDown(err: unknown): boolean {
  return (
    err instanceof TypeError &&
    (String(err).includes("fetch") ||
      String(err).includes("ECONNREFUSED") ||
      String(err).includes("NetworkError"))
  );
}

/** サブデバイス認証ヘッダ。raw fetch する箇所（バイナリ送受信・DL）でも同じ認証を通す。 */
export function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const sessionToken =
    typeof localStorage !== "undefined" ? localStorage.getItem("vyline:subdevice-session") : null;
  const installationId = getSubdeviceInstallationId();
  if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
  if (installationId) headers["X-Vyline-Installation-Id"] = installationId;
  return headers;
}

/**
 * EventSource はブラウザからカスタムヘッダを送れないため、events/stream 接続向けに
 * サブデバイス認証を専用 cookie へ写す。query param はプロキシのアクセスログに残るため使わない。
 * backend は events/stream パスに限ってこの cookie をヘッダ相当として受け付ける。
 */
export function ensureSubdeviceAuthCookies(): void {
  if (typeof document === "undefined") return;
  const sessionToken =
    typeof localStorage !== "undefined" ? localStorage.getItem("vyline:subdevice-session") : null;
  const installationId = getSubdeviceInstallationId();
  // Path はイベントストリームが実際に使う API 面に絞る。cookie はポートをまたぐため、
  // 同一ホストの他サービスへ漏れる面を最小化する。LAN は平文 HTTP のため Secure は付けられない
  // （付けるとブラウザが cookie を拒否する）。
  const write = (name: string, value: string | null) => {
    document.cookie = value
      ? `${name}=${encodeURIComponent(value)}; path=/api/line/; SameSite=Lax`
      : `${name}=; path=/api/line/; Max-Age=0`;
  };
  write("vyline-sd-token", sessionToken);
  write("vyline-sd-installation", installationId);
}

async function send(url: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(authHeaders());
  new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  try {
    return await fetch(url, { ...init, headers });
  } catch (err) {
    if (isBackendDown(err)) {
      throw new Error("Vyline backendに接続できません。起動状態を確認してください。");
    }
    throw new Error("Vyline backendへの通信に失敗しました。ネットワーク状態を確認してください。");
  }
}

async function readJson(res: Pick<Response, "ok" | "status" | "text">): Promise<unknown> {
  const text = await res.text();
  if (!text.trim()) {
    throw new Error(
      res.ok
        ? "サーバーが空の応答を返しました"
        : `サーバーエラー HTTP ${res.status}（backend のログを確認）`,
    );
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new Error("サーバー応答を読み取れませんでした。backendのログを確認してください。");
  }
}

export async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: HeadersInit,
): Promise<T> {
  const headers = new Headers(extraHeaders);
  if (body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const res = await send(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  return (await readJson(res)) as T;
}

/** backend のルーターの型から作るクライアント。`path` は backend/index.ts の `app.route` と揃える。 */
export const rpc = <T extends Hono<any, any, any>>(path: string) =>
  hc<T>(`${BASE}${path}`, { fetch: send });

/** hc は param を URL エンコードしないので、ここで行う。 */
export const encodeParams = <T extends Record<string, string>>(param: T): T =>
  Object.fromEntries(
    Object.entries(param).map(([key, value]) => [key, encodeURIComponent(value)]),
  ) as T;

/** `rpc` の応答の本文を読む。エラーの扱いは `request` と同じ。 */
export async function rpcJson<R extends ClientResponse<unknown>>(
  res: Promise<R>,
): Promise<Awaited<ReturnType<R["json"]>>> {
  return (await readJson(await res)) as Awaited<ReturnType<R["json"]>>;
}

export async function requestBlobGet(path: string): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, { headers: authHeaders() });
  } catch (err) {
    if (isBackendDown(err)) throw new Error("BACKEND_DOWN");
    throw new Error(`backend に接続できません: ${String(err)}`);
  }
  if (!response.ok) throw new Error(`ダウンロードに失敗しました: HTTP ${response.status}`);
  return response.blob();
}

export async function uploadBinary<T>(
  path: string,
  body: Blob,
  extraHeaders?: HeadersInit,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        ...authHeaders(),
        ...(extraHeaders ?? {}),
      },
      body,
    });
  } catch (err) {
    if (isBackendDown(err)) throw new Error("BACKEND_DOWN");
    throw new Error(`backend に接続できません（:3001 が起動しているか確認）: ${String(err)}`);
  }

  const text = await res.text();
  if (res.status === 413) {
    throw new Error(
      "リバースプロキシがアップロードchunkを拒否しました（HTTP 413）。Nginx の client_max_body_size が 512 KiB 未満になっていないか確認してください。",
    );
  }
  if (!text.trim()) {
    throw new Error(
      res.ok
        ? "サーバーが空の応答を返しました"
        : `サーバーエラー HTTP ${res.status}（backend のログを確認）`,
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`サーバー応答の解析に失敗しました: ${text.slice(0, 120)}`);
  }
}

export async function uploadAndroidBackupChunked(
  accountId: string,
  file: File,
  includeMedia: boolean,
  onProgress?: (uploadedBytes: number, totalBytes: number) => void,
): Promise<{ ok: boolean; sessionId?: string; error?: string }> {
  const basePath = `/line/${accountId}/restore/android-backup/chunked`;
  const init = await request<{
    ok: boolean;
    uploadId?: string;
    chunkSize?: number;
    error?: string;
  }>("POST", basePath, {
    sourceName: file.name || "naver_line",
    includeMedia,
    expectedBytes: file.size,
  });
  if (!init.ok || !init.uploadId) {
    throw new Error(init.error ?? "Androidバックアップの分割アップロードを開始できませんでした");
  }

  const chunkSize = Math.min(768 * 1024, Math.max(64 * 1024, Number(init.chunkSize ?? 512 * 1024)));
  let index = 0;
  for (let offset = 0; offset < file.size; offset += chunkSize, index += 1) {
    const end = Math.min(file.size, offset + chunkSize);
    const chunk = file.slice(offset, end);
    let lastError: unknown = null;
    let uploaded = false;
    for (let attempt = 1; attempt <= 3 && !uploaded; attempt += 1) {
      try {
        const response = await uploadBinary<{
          ok: boolean;
          receivedBytes?: number;
          expectedBytes?: number;
          error?: string;
        }>(`${basePath}/${encodeURIComponent(init.uploadId)}/chunks/${index}`, chunk);
        if (!response.ok) {
          throw new Error(response.error ?? `chunk ${index} の送信に失敗しました`);
        }
        onProgress?.(response.receivedBytes ?? end, file.size);
        uploaded = true;
      } catch (error) {
        lastError = error;
        if (attempt < 3) {
          await new Promise((resolve) => window.setTimeout(resolve, attempt * 250));
        }
      }
    }
    if (!uploaded) {
      throw lastError instanceof Error
        ? lastError
        : new Error(`chunk ${index} の送信に失敗しました`);
    }
  }

  return request<{ ok: boolean; sessionId?: string; error?: string }>(
    "POST",
    `${basePath}/${encodeURIComponent(init.uploadId)}/complete`,
  );
}

export async function requestBlob<T>(method: string, path: string, blob: Blob): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "Content-Type": blob.type || "application/octet-stream",
      ...authHeaders(),
    },
    body: blob,
  });
  const text = await res.text();
  if (!text.trim()) throw new Error(`サーバーが空の応答を返しました (HTTP ${res.status})`);
  const parsed = JSON.parse(text) as T & { error?: string };
  if (!res.ok) throw new Error(parsed.error ?? `HTTP ${res.status}`);
  return parsed;
}
