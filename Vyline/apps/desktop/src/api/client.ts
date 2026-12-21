/**
 * api/client.ts
 *
 * backend への HTTP クライアント。
 * Vite の proxy 経由で /api/* → http://localhost:3001/* に転送される。
 * 型は @vyline/types から import する。
 */

import type {
  ProfileResponse,
  ChatsResponse,
  BootstrapResponse,
  MessagesResponse,
  MessagesDeltaResponse,
  EventsPollResponse,
  ReadReceiptsResponse,
  SendResponse,
  UnsendResponse,
  EditResponse,
  EditNoticeResponse,
  AccountsResponse,
  SessionsResponse,
  LoginResult,
  QrPollResponse,
  EmailPollResponse,
  CallRouteResponse,
  CallStartResponse,
  CallStatusResponse,
  CallActiveResponse,
  CallType,
  Message,
  AccountSettings,
  PeerKeyStatusResponse,
  ApiResult,
} from "@vyline/types";

import { downloadBlob } from "../utils/clipboard.js";

export interface Announcement {
  announcementSeq: string;
  text: string;
  link: string;
  creatorMid: string;
  createdTime: number;
}

interface AgentIHistoryItem {
  role: "user" | "assistant";
  text: string;
}

const BASE = "/api";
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
function authHeaders(): Record<string, string> {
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

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: HeadersInit,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...authHeaders(),
        ...(extraHeaders ?? {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if (isBackendDown(err)) {
      throw new Error("Vyline backendに接続できません。起動状態を確認してください。");
    }
    throw new Error("Vyline backendへの通信に失敗しました。ネットワーク状態を確認してください。");
  }

  const text = await res.text();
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
    throw new Error("サーバー応答を読み取れませんでした。backendのログを確認してください。");
  }
}

async function requestBlobGet(path: string): Promise<Blob> {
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

async function uploadBinary<T>(path: string, body: Blob, extraHeaders?: HeadersInit): Promise<T> {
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

async function uploadAndroidBackupChunked(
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

async function requestBlob<T>(method: string, path: string, blob: Blob): Promise<T> {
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

// ─── api ──────────────────────────────────────

export const api = {
  updater: {
    capability: () =>
      request<{ ok: boolean; canLaunchInstaller: boolean }>("GET", "/updater/capability"),
    launchInstaller: (version: string, channel: "stable" | "beta") =>
      request<{ ok: boolean; launched?: boolean; error?: string }>("POST", "/updater/launch", {
        version,
        channel,
      }),
  },
  subdevices: {
    createPairing: (accountId: string, origin?: string) =>
      request<{
        ok: boolean;
        token?: string;
        expiresAt?: number;
        pairingUrl?: string;
        lanAccessRequired?: boolean;
        error?: string;
      }>("POST", "/auth/subdevices/pairing", { accountId, origin }),
    list: () =>
      request<{
        ok: boolean;
        devices?: Array<{
          id: string;
          accountId: string;
          name: string;
          platform: "ios" | "android" | "web" | "unknown";
          createdAt: string;
          lastSeenAt: string | null;
          blocked: boolean;
        }>;
      }>("GET", "/auth/subdevices"),
    remove: (id: string) =>
      request<{ ok: boolean }>("DELETE", `/auth/subdevices/${encodeURIComponent(id)}`),
    block: (id: string) =>
      request<{ ok: boolean }>("POST", `/auth/subdevices/${encodeURIComponent(id)}/block`),
    unblock: (id: string) =>
      request<{ ok: boolean }>("DELETE", `/auth/subdevices/${encodeURIComponent(id)}/block`),
    pairingInfo: (token: string) =>
      request<{ ok: boolean; expiresAt?: number }>(
        "GET",
        `/auth/subdevices/pairing/${encodeURIComponent(token)}`,
      ),
    complete: (token: string, name: string, platform: "ios" | "android" | "web" | "unknown") =>
      request<{
        ok: boolean;
        sessionToken?: string;
        device?: { accountId: string };
        error?: string;
      }>("POST", `/auth/subdevices/pairing/${encodeURIComponent(token)}/complete`, {
        name,
        platform,
      }),
    heartbeat: (sessionToken: string) =>
      request<{ ok: boolean; device?: { accountId: string } }>(
        "POST",
        "/auth/subdevices/heartbeat",
        undefined,
        {
          Authorization: `Bearer ${sessionToken}`,
        },
      ),
  },
  agentI: {
    chat: (
      accountId: string,
      prompt: string,
      history?: AgentIHistoryItem[],
      authMode?: "anonymous" | "authenticated",
    ) =>
      request<{ ok: boolean; text?: string; error?: string }>(
        "POST",
        `/beta/agent-i/${encodeURIComponent(accountId)}/chat`,
        { prompt, history, authMode },
      ),
    credentialStatus: (accountId: string) =>
      request<{ ok: boolean; yahooCookieConfigured?: boolean }>(
        "GET",
        `/beta/agent-i/${encodeURIComponent(accountId)}/credentials`,
      ),
    setYahooCookie: (accountId: string, yahooCookie: string) =>
      request<{ ok: boolean; error?: string }>(
        "PUT",
        `/beta/agent-i/${encodeURIComponent(accountId)}/credentials`,
        { yahooCookie },
      ),
    clearYahooCookie: (accountId: string) =>
      request<{ ok: boolean }>(
        "DELETE",
        `/beta/agent-i/${encodeURIComponent(accountId)}/credentials`,
      ),
    reset: (accountId: string) =>
      request<{ ok: boolean }>("DELETE", `/beta/agent-i/${encodeURIComponent(accountId)}/session`),
  },
  auth: {
    loginEmail: (params: { accountId: string; email: string; password: string }) =>
      request<LoginResult>("POST", "/auth/login/email", params),

    loginEmailPoll: (accountId: string) =>
      request<EmailPollResponse>("GET", `/auth/login/email/${accountId}`),

    loginQrStart: (accountId: string) =>
      request<LoginResult>("POST", "/auth/login/qr", { accountId }),

    loginQrPoll: (accountId: string) =>
      request<QrPollResponse>("GET", `/auth/login/qr/${accountId}`),

    contentQrStart: (accountId: string) =>
      request<LoginResult>("POST", "/auth/content/qr", { accountId }),

    contentQrPoll: (accountId: string) =>
      request<QrPollResponse>("GET", `/auth/content/qr/${encodeURIComponent(accountId)}`),

    loginToken: (params: {
      accountId: string;
      authToken: string;
      deviceMode?: "IOS" | "IOSIPAD" | "ANDROIDSECONDARY" | "DESKTOPWIN" | "DESKTOPMAC";
    }) => request<LoginResult>("POST", "/auth/login/token", params),

    getToken: (accountId: string) =>
      request<{ ok: boolean; token?: string; error?: string }>(
        "GET",
        `/auth/token/${encodeURIComponent(accountId)}`,
      ),

    restore: (accountId: string) => request<LoginResult>("POST", "/auth/restore", { accountId }),

    switch_: (accountId: string) =>
      request<{ ok: boolean; accountId: string; restored?: boolean; error?: string }>(
        "POST",
        `/auth/switch/${encodeURIComponent(accountId)}`,
      ),

    accounts: () => request<AccountsResponse>("GET", "/auth/accounts"),

    windowsLineTokens: () =>
      request<{
        ok: boolean;
        scanId?: string;
        scannedAt?: string;
        tokens?: Array<{
          index: number;
          kind: "access" | "refresh" | "unknown";
          status: "usable" | "unusable";
          fingerprint: string;
          expiresAt?: number;
          remainingSeconds: number;
          pairedIndex?: number;
        }>;
        error?: string;
      }>("GET", "/auth/windows-line-tokens"),

    importWindowsLineToken: (params: {
      accountId: string;
      scanId: string;
      candidateIndex: number;
    }) =>
      request<{ ok: boolean; accountId?: string; pairedRefreshSaved?: boolean; error?: string }>(
        "POST",
        "/auth/windows-line-tokens/import",
        params,
      ),

    sessions: () => request<SessionsResponse>("GET", "/auth/sessions"),

    logout: (accountId: string) =>
      request<{ ok: boolean; accountId?: string }>(
        "POST",
        `/auth/logout/${encodeURIComponent(accountId)}`,
      ),

    deleteSession: (accountId: string, opts?: { logout?: boolean }) =>
      request<{ ok: boolean }>(
        "DELETE",
        `/auth/sessions/${encodeURIComponent(accountId)}${opts?.logout ? "?logout=1" : ""}`,
      ),

    deleteAccount: (accountId: string) =>
      request<{ ok: boolean }>("DELETE", `/auth/accounts/${accountId}`),
  },

  line: {
    squareStatus: (accountId: string) =>
      request<{ ok: boolean; enabled: boolean }>(
        "GET",
        `/line/${encodeURIComponent(accountId)}/square/status`,
      ),

    squareEnable: (accountId: string) =>
      request<{ ok: boolean; enabled: boolean }>(
        "POST",
        `/line/${encodeURIComponent(accountId)}/square/enable`,
        { enabled: true },
      ),

    squareDisable: (accountId: string) =>
      request<{ ok: boolean; enabled: boolean }>(
        "POST",
        `/line/${encodeURIComponent(accountId)}/square/disable`,
      ),

    squareOverview: (accountId: string) =>
      request<{
        ok: boolean;
        stale?: boolean;
        squares: Array<{ mid: string; name: string; profileImageObsHash?: string; desc?: string }>;
        rooms: Array<{ id: string; name?: string; parentSquareId?: string | null }>;
      }>("GET", `/line/${encodeURIComponent(accountId)}/square/overview`),

    squareCreate: (accountId: string, name: string, description: string) =>
      request<{
        ok: boolean;
        square: { mid: string; name: string };
        room: { id: string; name: string; parentSquareId: string };
      }>("POST", `/line/${encodeURIComponent(accountId)}/square/create`, { name, description }),

    squareAnnouncements: (accountId: string, roomId: string) =>
      request<{
        ok: boolean;
        announcements: Array<{
          announcementSeq: string | number;
          type: number;
          contents: unknown;
          createdAt: string | number;
          creator: string;
        }>;
      }>(
        "GET",
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/announcements`,
      ),

    squareCreateAnnouncement: (accountId: string, roomId: string, messageId: string) =>
      request<{ ok: boolean }>(
        "POST",
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/announcements`,
        { messageId },
      ),

    squareDeleteAnnouncement: (accountId: string, roomId: string, sequence: string | number) =>
      request<{ ok: boolean }>(
        "DELETE",
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/announcements/${encodeURIComponent(String(sequence))}`,
      ),

    squareInvitation: (accountId: string, roomId: string) =>
      request<{ ok: boolean; invitationURL: string }>(
        "GET",
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/invitation`,
      ),

    squareSearch: (accountId: string, query: string) =>
      request<{
        ok: boolean;
        error?: string;
        retryAfterMs?: number;
        squares?: Array<{
          mid: string;
          name: string;
          desc?: string;
          invitationURL?: string;
          profileImageObsHash?: string;
        }>;
      }>(
        "GET",
        `/line/${encodeURIComponent(accountId)}/square/search?q=${encodeURIComponent(query)}`,
      ),

    squareMessages: (accountId: string, roomId: string, limit = 50, threadMid?: string) =>
      request<{
        ok: boolean;
        stale?: boolean;
        roomId: string;
        mySquareMemberMid?: string | null;
        messages: Array<{
          message?: {
            id: string;
            text?: string;
            createdTime?: number | string;
            from?: string;
            contentType?: number | string;
          };
          threadInfo?: { chatThreadMid?: string; threadRoot?: boolean };
        }>;
        continuationToken: string | null;
        threadMid: string | null;
      }>(
        "GET",
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/messages?limit=${limit}${threadMid ? `&threadMid=${encodeURIComponent(threadMid)}` : ""}`,
      ),

    squareThreadSendMessage: (
      accountId: string,
      roomId: string,
      threadMid: string,
      operationId: string,
      text: string,
    ) =>
      request<{ ok: boolean; error?: string; retryAfterMs?: number }>(
        "POST",
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/threads/${encodeURIComponent(threadMid)}/messages`,
        { operationId, text },
      ),

    squareThreadContext: (accountId: string, roomId: string, threadMid: string) =>
      request<{
        ok: boolean;
        state: number | string;
        membershipState: number | string | null;
        rootMessage?: unknown;
      }>(
        "GET",
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/threads/${encodeURIComponent(threadMid)}`,
      ),

    squareThreadJoin: (accountId: string, roomId: string, threadMid: string) =>
      request<{ ok: boolean }>(
        "POST",
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/threads/${encodeURIComponent(threadMid)}/join`,
      ),

    squareMembers: (accountId: string, roomId: string, cursor?: string, limit = 100) =>
      request<{
        ok: boolean;
        members: Array<{
          squareMemberMid: string;
          displayName: string;
          profileImageObsHash?: string;
          role: string | number;
        }>;
        continuationToken: string | null;
      }>(
        "GET",
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/members?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      ),

    squareMediaPreview: async (accountId: string, roomId: string, messageId: string) => {
      const fetchBackend = captureBackendFetch();
      const response = await fetchBackend(
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}/media-preview`,
      );
      if (!response.ok) throw new Error("Square media preview unavailable");
      return response.blob();
    },

    squareSendMessage: (accountId: string, roomId: string, operationId: string, text: string) =>
      request<{ ok: boolean; error?: string; retryAfterMs?: number }>(
        "POST",
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/messages`,
        { operationId, text },
      ),

    squareSendSticker: (
      accountId: string,
      roomId: string,
      operationId: string,
      packageId: string,
      stickerId: string,
      isPremium = false,
    ) =>
      request<{ ok: boolean; error?: string; retryAfterMs?: number }>(
        "POST",
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/stickers`,
        { operationId, packageId, stickerId, isPremium },
      ),

    squareMarkRead: (accountId: string, roomId: string, messageId: string, threadMid?: string) =>
      request<{ ok: boolean }>(
        "POST",
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}/read`,
        threadMid ? { threadMid } : {},
      ),

    squareReact: (
      accountId: string,
      roomId: string,
      messageId: string,
      reaction: "NICE" | "LOVE" | "FUN" | "AMAZING" | "SAD" | "OMG",
      threadMid?: string,
    ) =>
      request<{ ok: boolean }>(
        "POST",
        `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}/reactions`,
        { reaction, ...(threadMid ? { threadMid } : {}) },
      ),

    getProfile: (accountId: string) =>
      request<ProfileResponse>("GET", `/line/${accountId}/getProfile`),

    bootstrap: (accountId: string) =>
      request<BootstrapResponse>("GET", `/line/${accountId}/bootstrap`),

    getMessageBoxes: (
      accountId: string,
      opts?: { light?: boolean; refresh?: boolean; force?: boolean },
    ) => {
      const q = new URLSearchParams();
      if (opts?.light) q.set("light", "1");
      if (opts?.refresh) q.set("refresh", "1");
      if (opts?.force) q.set("force", "1");
      const qs = q.toString();
      return request<ChatsResponse>(
        "GET",
        `/line/${accountId}/getMessageBoxes${qs ? `?${qs}` : ""}`,
      );
    },

    getPreviousMessagesV2WithRequest: (
      accountId: string,
      chatMid: string,
      limit = 30,
      opts?: {
        beforeMessageId?: string;
        beforeDeliveredTime?: number;
        force?: boolean;
        local?: boolean;
      },
    ) => {
      const q = new URLSearchParams({ limit: String(limit) });
      if (opts?.beforeMessageId) q.set("beforeMessageId", opts.beforeMessageId);
      if (opts?.beforeDeliveredTime != null) {
        q.set("beforeDeliveredTime", String(opts.beforeDeliveredTime));
      }
      if (opts?.force) q.set("force", "1");
      if (opts?.local) q.set("local", "1");
      return request<MessagesResponse>(
        "GET",
        `/line/${accountId}/getPreviousMessagesV2WithRequest/${encodeURIComponent(chatMid)}?${q}`,
      );
    },

    searchMessages: (accountId: string, chatMid: string, query: string, regex = false) => {
      const params = new URLSearchParams({ q: query });
      if (regex) params.set("regex", "1");
      return request<{ ok: boolean; messages: Message[]; truncated: boolean }>(
        "GET",
        `/line/${encodeURIComponent(accountId)}/messages/${encodeURIComponent(chatMid)}/search?${params}`,
      );
    },

    linkPreview: (accountId: string, url: string) =>
      request<{
        ok: boolean;
        preview: {
          url: string;
          title: string;
          description: string;
          site: string;
          imageId?: string;
        } | null;
      }>("POST", `/line/${encodeURIComponent(accountId)}/link-preview`, { url }),

    linkPreviewImage: (accountId: string, imageId: string) =>
      requestBlobGet(
        `/line/${encodeURIComponent(accountId)}/link-preview/image/${encodeURIComponent(imageId)}`,
      ),

    /** チャット履歴を JSON / TXT でダウンロード（復号済み） */
    exportChat: async (accountId: string, chatMid: string, format: "json" | "txt" = "json") => {
      const res = await fetch(
        `${BASE}/line/${accountId}/export/${encodeURIComponent(chatMid)}?format=${format}`,
        { headers: authHeaders() },
      );
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(err?.error ?? `export failed (${res.status})`);
      }
      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(disposition);
      const filename = match?.[1] ?? `vyline-export.${format}`;
      downloadBlob(blob, filename);
    },

    sendMessage: (
      accountId: string,
      chatMid: string,
      text: string,
      opts?: {
        relatedMessageId?: string;
        contentMetadata?: Record<string, string>;
        mute?: boolean;
        allowPlain?: boolean;
      },
    ) =>
      request<SendResponse>("POST", `/line/${accountId}/sendMessage`, {
        chatMid,
        text,
        ...opts,
      }),

    sendMedia: (
      accountId: string,
      chatMid: string,
      dataBase64: string,
      opts?: { mimeType?: string; filename?: string; mediaType?: string; allowPlain?: boolean },
    ) =>
      request<SendResponse>("POST", `/line/${accountId}/send-media`, {
        chatMid,
        dataBase64,
        ...opts,
      }),

    sendMediaBatch: (
      accountId: string,
      chatMid: string,
      items: Array<{
        dataBase64: string;
        mimeType?: string;
        filename?: string;
        mediaType?: string;
      }>,
      opts?: { allowPlain?: boolean },
    ) =>
      request<ApiResult<{ count?: number; e2ee?: boolean }>>(
        "POST",
        `/line/${accountId}/send-media-batch`,
        {
          chatMid,
          items,
          ...opts,
        },
      ),

    sendSticker: (
      accountId: string,
      chatMid: string,
      opts: { packageId: string; stickerId: string; isPremium?: boolean; allowPlain?: boolean },
    ) =>
      request<SendResponse>("POST", `/line/${accountId}/send-sticker`, {
        chatMid,
        ...opts,
      }),

    canCreateCombinationSticker: (accountId: string, packageIds: string[]) =>
      request<{ ok: boolean; canCreate: boolean; usablePackageIds: string[]; error?: string }>(
        "POST",
        `/line/${accountId}/canCreateCombinationSticker`,
        { packageIds },
      ),

    isStickerAvailableForCombinationSticker: (accountId: string, packageId: string) =>
      request<{ ok: boolean; availableForCombinationSticker: boolean; error?: string }>(
        "POST",
        `/line/${accountId}/isStickerAvailableForCombinationSticker`,
        { packageId },
      ),

    createCombinationSticker: (
      accountId: string,
      items: Array<{
        packageId: string;
        stickerId: string;
      }>,
      opts?: { idOfPreviousVersionOfCombinationSticker?: string },
    ) =>
      request<{ ok: boolean; id: string; error?: string }>(
        "POST",
        `/line/${accountId}/createCombinationSticker`,
        opts?.idOfPreviousVersionOfCombinationSticker
          ? {
              items,
              idOfPreviousVersionOfCombinationSticker: opts.idOfPreviousVersionOfCombinationSticker,
            }
          : { items },
      ),

    sendCombinationSticker: (
      accountId: string,
      chatMid: string,
      items: Array<{
        packageId: string;
        stickerId: string;
        x?: number;
        y?: number;
        size?: number;
      }>,
      opts?: { idOfPreviousVersionOfCombinationSticker?: string; allowPlain?: boolean },
    ) =>
      request<SendResponse>("POST", `/line/${accountId}/send-combination-sticker`, {
        chatMid,
        items,
        ...(opts?.idOfPreviousVersionOfCombinationSticker
          ? {
              idOfPreviousVersionOfCombinationSticker: opts.idOfPreviousVersionOfCombinationSticker,
            }
          : {}),
        ...(opts?.allowPlain ? { allowPlain: true } : {}),
      }),

    sendEmoji: (
      accountId: string,
      chatMid: string,
      opts: { packageId: string; sticonId: string; allowPlain?: boolean },
    ) =>
      request<SendResponse>("POST", `/line/${accountId}/send-emoji`, {
        chatMid,
        ...opts,
      }),

    /** 相手の TOFU ピン留め公開鍵＋最新の鍵変更記録 (H2) */
    getPeerKeyStatus: (accountId: string, mid: string) =>
      request<PeerKeyStatusResponse>(
        "GET",
        `/line/${encodeURIComponent(accountId)}/e2ee/peer-key/${encodeURIComponent(mid)}`,
      ),

    /** ユーザー確認後の新鍵受け入れ (確認したフィンガープリント付き) */
    acceptPeerKeyChange: (accountId: string, mid: string, expectedNewFingerprint?: string) =>
      request<PeerKeyStatusResponse>(
        "POST",
        `/line/${encodeURIComponent(accountId)}/e2ee/peer-key/accept`,
        { mid, expectedNewFingerprint },
      ),

    getOwnedStickers: (accountId: string) =>
      request<{
        ok: boolean;
        error?: string;
        premium?: {
          active: boolean;
          planType?: string | number;
          validUntil?: number;
          onFreeTrial?: boolean;
          willExpire?: boolean;
        };
        stickerPacks?: Array<{
          packageId: string;
          name: string;
          type: "sticker" | "emoji";
          tabUrl: string;
          items: Array<{ id: string; url: string; alt?: string; animated?: boolean }>;
        }>;
        emojiPacks?: Array<{
          packageId: string;
          name: string;
          type: "sticker" | "emoji";
          tabUrl: string;
          items: Array<{ id: string; url: string; alt?: string; animated?: boolean }>;
        }>;
      }>("GET", `/line/${accountId}/stickers`),

    stickers: (accountId: string) => api.line.getOwnedStickers(accountId),

    commonGroups: (accountId: string, targetMid: string, excludeChatId?: string) =>
      request<{
        ok: boolean;
        groups?: Array<{
          chatMid: string;
          name: string;
          thumbnailUrl?: string;
          memberMids: string[];
        }>;
        error?: string;
      }>(
        "GET",
        `/line/${encodeURIComponent(accountId)}/getCommonGroupIds/${encodeURIComponent(targetMid)}${
          excludeChatId ? `?exclude=${encodeURIComponent(excludeChatId)}` : ""
        }`,
      ),

    createGroup: (
      accountId: string,
      name: string,
      memberMids: string[],
      mode: "group" | "room" = "group",
    ) =>
      request<{
        ok: boolean;
        chat?: { chatMid: string; name: string };
        error?: string;
        code?: string;
        createGroupBanned?: boolean;
      }>("POST", `/line/${encodeURIComponent(accountId)}/createChat`, { name, memberMids, mode }),

    updateChatPicture: (
      accountId: string,
      chatMid: string,
      bytes: ArrayBuffer,
      mime = "image/jpeg",
    ) =>
      uploadBinary<{ ok: boolean; error?: string }>(
        `/line/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatMid)}/picture`,
        new Blob([bytes], { type: mime }),
        { "Content-Type": mime },
      ),

    deleteFriend: (accountId: string, mid: string) =>
      request<{ ok: boolean; error?: string }>(
        "DELETE",
        `/line/${encodeURIComponent(accountId)}/contacts/${encodeURIComponent(mid)}`,
      ),

    updateChatName: (accountId: string, chatMid: string, name: string) =>
      request<{ ok: boolean; error?: string }>(
        "PATCH",
        `/line/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatMid)}`,
        { name },
      ),

    updateGroupNotifications: (accountId: string, chatMid: string, disabled: boolean) =>
      request<{ ok: boolean; error?: string }>(
        "PATCH",
        `/line/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatMid)}/settings`,
        { notificationDisabled: disabled },
      ),

    updateGroupInviteTicket: (accountId: string, chatMid: string, prevented: boolean) =>
      request<{ ok: boolean; error?: string }>(
        "PATCH",
        `/line/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatMid)}/settings`,
        { preventedJoinByTicket: prevented },
      ),

    unsendMessage: (accountId: string, messageId: string) =>
      request<UnsendResponse>("POST", `/line/${accountId}/unsendMessage`, { messageId }),

    restoreRevokedMessage: (accountId: string, chatMid: string, messageId: string) =>
      request<{ ok: boolean; error?: string; text?: string | null; contentType?: string }>(
        "POST",
        `/line/${accountId}/restore?chatMid=${encodeURIComponent(chatMid)}`,
        { messageId },
      ),

    deleteRevokedMessage: (accountId: string, chatMid: string, messageId: string) =>
      request<{ ok: boolean; error?: string }>(
        "DELETE",
        `/line/${encodeURIComponent(accountId)}/messages/${encodeURIComponent(chatMid)}/${encodeURIComponent(messageId)}`,
      ),

    editMessage: (accountId: string, chatMid: string, messageId: string, text: string) =>
      request<EditResponse>("POST", `/line/${accountId}/edit`, { chatMid, messageId, text }),

    getEditNotice: (accountId: string, chatMid: string) =>
      request<EditNoticeResponse>("GET", `/line/${accountId}/getEditNotice/${chatMid}`),

    getMessageHistory: (accountId: string, chatMid: string, messageId: string) =>
      request<{ ok: true; history: Message["history"] }>(
        "GET",
        `/line/${accountId}/getMessageHistory/${encodeURIComponent(chatMid)}/${encodeURIComponent(messageId)}`,
      ),

    /** 相手ユーザーのプロフィール取得 (アイコン URL 用) */
    getContact: (accountId: string, targetMid: string) =>
      request<ProfileResponse>("GET", `/line/${accountId}/getContact/${targetMid}`),

    contactProfile: (accountId: string, targetMid: string) =>
      request<ProfileResponse>(
        "GET",
        `/line/${accountId}/getContact/${encodeURIComponent(targetMid)}`,
      ),

    chatMembers: (accountId: string, chatMid: string) =>
      request<{
        ok: boolean;
        members?: Array<{ mid: string; displayName: string; thumbnailUrl?: string }>;
      }>("GET", `/line/${accountId}/getChatMembers/${encodeURIComponent(chatMid)}`),

    addFriendByMid: (accountId: string, mid: string) =>
      request<{ ok: boolean; error?: string }>(
        "POST",
        `/line/${encodeURIComponent(accountId)}/contacts/${encodeURIComponent(mid)}/add`,
        {},
      ),

    /** Vyline プロフィール/グループキャッシュ */
    getVylineCache: (accountId: string) =>
      request<{
        ok: boolean;
        profiles?: Record<
          string,
          {
            mid: string;
            displayName: string;
            thumbnailUrl?: string;
            statusMessage?: string;
            musicProfile?: string;
            birthday?: string;
            backgroundUrl?: string;
            updatedAt: number;
          }
        >;
        groups?: Record<string, unknown>;
        error?: string;
      }>("GET", `/line/${accountId}/vyline/cache`),

    getVylineStorageInfo: () =>
      request<{
        ok: boolean;
        driveLetter?: string;
        disk?: { totalBytes: number; freeBytes: number; usedBytes: number };
        vylineTotal: number;
        cacheSize: number;
        savedMediaSize: number;
        cache: {
          cdn: number;
          icons: number;
        };
        savedMedia: {
          image: number;
          video: number;
          audio: number;
          file: number;
        };
        error?: string;
      }>("GET", "/line/vyline/storage"),

    clearCache: (accountId: string) =>
      request<{ ok: boolean; removed?: number; error?: string }>(
        "DELETE",
        `/line/${accountId}/vyline/cache`,
      ),

    clearCdnCache: () =>
      request<{ ok: boolean; removed?: number; error?: string }>(
        "DELETE",
        "/line/vyline/cache/cdn",
      ),

    clearIconCache: () =>
      request<{ ok: boolean; removed?: number; error?: string }>(
        "DELETE",
        "/line/vyline/cache/icons",
      ),

    clearSavedMedia: (accountId: string) =>
      request<{ ok: boolean; removed?: number; error?: string }>(
        "DELETE",
        `/line/${accountId}/vyline/saved-media`,
      ),

    clearSavedMediaByType: (accountId: string, type: string) =>
      request<{ ok: boolean; removed?: number; type?: string; error?: string }>(
        "DELETE",
        `/line/${accountId}/vyline/saved-media/${type}`,
      ),

    warmCache: (accountId: string, mids: string[]) =>
      request<{ ok: boolean; profiles?: Record<string, unknown>; count?: number; error?: string }>(
        "POST",
        `/line/${accountId}/vyline/warm`,
        { mids },
      ),

    getChatMembers: (accountId: string, chatMid: string) =>
      request<{
        ok: boolean;
        chatMid?: string;
        name?: string;
        thumbnailUrl?: string;
        members?: Array<{
          mid: string;
          displayName: string;
          thumbnailUrl?: string;
          statusMessage?: string;
        }>;
        fromCache?: boolean;
        error?: string;
      }>("GET", `/line/${accountId}/getChatMembers/${encodeURIComponent(chatMid)}`),

    updateProfileAttributes: (
      accountId: string,
      body: {
        displayName?: string;
        statusMessage?: string;
        phoneticName?: string;
        musicProfile?: string;
      },
    ) => request<ProfileResponse>("PATCH", `/line/${accountId}/updateProfileAttributes`, body),

    updateProfileImage: (accountId: string, bytes: ArrayBuffer, mime = "image/jpeg") =>
      fetch(`${BASE}/line/${encodeURIComponent(accountId)}/profile/image`, {
        method: "POST",
        headers: { "Content-Type": mime, ...authHeaders() },
        body: bytes,
      }).then(async (res) => {
        const text = await res.text();
        return JSON.parse(text || "{}") as ProfileResponse & { objId?: string };
      }),

    updateProfileBackground: (accountId: string, bytes: ArrayBuffer, mime = "image/jpeg") =>
      fetch(`${BASE}/line/${encodeURIComponent(accountId)}/profile/background`, {
        method: "POST",
        headers: { "Content-Type": mime, ...authHeaders() },
        body: bytes,
      }).then(async (res) => {
        const text = await res.text();
        return JSON.parse(text || "{}") as {
          ok: boolean;
          objId?: string;
          backgroundUrl?: string;
          error?: string;
        };
      }),

    updateContactSetting: (accountId: string, mid: string, displayNameOverride: string | null) =>
      request<{ ok: boolean; error?: string }>(
        "PATCH",
        `/line/${accountId}/updateContactSetting/${encodeURIComponent(mid)}`,
        { displayNameOverride },
      ),

    leaveChat: (accountId: string, chatMid: string) =>
      request<{ ok: boolean; error?: string; alreadyLeft?: boolean }>(
        "POST",
        `/line/${accountId}/chats/${encodeURIComponent(chatMid)}/leave`,
      ),

    getChatLocks: (accountId: string) =>
      request<{ ok: boolean; chatMids?: string[]; error?: string }>(
        "GET",
        `/line/${accountId}/chat-locks`,
      ),

    setChatLocked: (accountId: string, chatMid: string, locked: boolean) =>
      request<{ ok: boolean; locked?: boolean; chatMids?: string[]; error?: string }>(
        "PUT",
        `/line/${accountId}/chat-locks/${encodeURIComponent(chatMid)}`,
        { locked },
      ),

    blockContact: (accountId: string, mid: string, sqliteDiffSync = false) =>
      request<{ ok: boolean; error?: string }>(
        "POST",
        `/line/${accountId}/blockContact/${encodeURIComponent(mid)}${sqliteDiffSync ? "?sqliteDiffSync=1" : ""}`,
      ),

    unblockContact: (accountId: string, mid: string, sqliteDiffSync = false) =>
      request<{ ok: boolean; error?: string }>(
        "DELETE",
        `/line/${accountId}/unblockContact/${encodeURIComponent(mid)}${sqliteDiffSync ? "?sqliteDiffSync=1" : ""}`,
      ),

    getBlockedContactIds: (accountId: string) =>
      request<{ ok: boolean; mids?: string[]; error?: string }>(
        "GET",
        `/line/${accountId}/getBlockedContactIds`,
      ),

    blockedContacts: (accountId: string, sqliteDiffSync = false) =>
      request<{ ok: boolean; mids?: string[]; error?: string }>(
        "GET",
        `/line/${accountId}/getBlockedContactIds${sqliteDiffSync ? "?sqliteDiffSync=1" : ""}`,
      ),

    verifyFriendBlockStatus: (accountId: string, mid?: string) =>
      request<{
        ok: boolean;
        results?: Array<{
          mid: string;
          status: "blocked" | "not_blocked" | "skipped" | "unknown";
          reason: string;
          official: boolean;
        }>;
        error?: string;
      }>("POST", `/line/${accountId}/block-verification`, mid ? { mid } : {}),

    createChat: (accountId: string, name: string, memberMids: string[]) =>
      request<{
        ok: boolean;
        chat?: { chatMid: string; name: string };
        error?: string;
        code?: string;
        createGroupBanned?: boolean;
      }>("POST", `/line/${accountId}/createChat`, { name, memberMids }),

    getFeatureLocks: (accountId: string) =>
      request<{
        ok: boolean;
        locks?: {
          createGroupBanned: boolean;
          createGroupBannedAt: string | null;
          createGroupBannedReason: string | null;
        };
      }>("GET", `/line/${accountId}/feature-locks`),

    releaseCreateGroupBan: (accountId: string) =>
      request<{
        ok: boolean;
        locks?: {
          createGroupBanned: boolean;
          createGroupBannedAt: string | null;
          createGroupBannedReason: string | null;
        };
      }>("DELETE", `/line/${accountId}/feature-locks/create-group-ban`),

    inviteIntoChat: (accountId: string, chatMid: string, memberMids: string[]) =>
      request<{ ok: boolean; error?: string }>(
        "POST",
        `/line/${accountId}/inviteIntoChat/${encodeURIComponent(chatMid)}`,
        { memberMids },
      ),

    getProxySettings: (accountId: string) =>
      request<{ ok: boolean; proxy?: { enabled: boolean; url: string } }>(
        "GET",
        `/line/${accountId}/proxy`,
      ),

    setProxySettings: (accountId: string, enabled: boolean, url: string) =>
      request<{ ok: boolean; proxy?: { enabled: boolean; url: string }; error?: string }>(
        "PUT",
        `/line/${accountId}/proxy`,
        { enabled, url },
      ),

    reactToMessage: (
      accountId: string,
      messageId: string,
      reaction: "NICE" | "LOVE" | "FUN" | "AMAZING" | "SAD" | "OMG" | "UNDO",
    ) =>
      request<{ ok: boolean; error?: string }>(
        "POST",
        `/line/${accountId}/messages/${encodeURIComponent(messageId)}/react`,
        { reaction },
      ),

    react: (
      accountId: string,
      messageId: string,
      reaction: "NICE" | "LOVE" | "FUN" | "AMAZING" | "SAD" | "OMG" | "UNDO",
    ) => api.line.reactToMessage(accountId, messageId, reaction),

    reindexMessages: (accountId: string) =>
      request<{ ok: boolean; chats?: number; messages?: number; error?: string }>(
        "POST",
        `/line/${accountId}/index`,
      ),

    setNotificationsEnabled: (accountId: string, enable: boolean) =>
      request<{ ok: boolean; masterEnable?: boolean; error?: string }>(
        "POST",
        `/line/${accountId}/setNotificationsEnabled`,
        { enable },
      ),

    /** 既読にする */
    markAsRead: (accountId: string, chatMid: string, lastMessageId?: string) =>
      request<{ ok: boolean; error?: string; lastMessageId?: string }>(
        "POST",
        `/line/${accountId}/sendChatChecked`,
        {
          chatMid,
          lastMessageId,
        },
      ),
    sendChatChecked: (accountId: string, chatMid: string, lastMessageId?: string) =>
      request<{ ok: boolean; lastMessageId?: string }>(
        "POST",
        `/line/${accountId}/sendChatChecked`,
        {
          chatMid,
          lastMessageId,
        },
      ),

    markAllAsRead: (accountId: string, chatMids?: string[]) =>
      request<{ ok: boolean; count?: number }>("POST", `/line/${accountId}/read-all`, {
        chatMids,
      }),

    markReadBatch: (
      accountId: string,
      targets: Array<{ chatMid: string; lastMessageId: string }>,
    ) =>
      request<{ ok: boolean; count?: number }>("POST", `/line/${accountId}/read-batch`, {
        targets,
      }),

    /** 自分の送信メッセージの既読状態（軽量） */
    getMessageReadRange: (
      accountId: string,
      chatMid: string,
      messageIds: string[],
      opts?: { force?: boolean },
    ) =>
      request<ReadReceiptsResponse>(
        "GET",
        `/line/${accountId}/getMessageReadRange/${encodeURIComponent(chatMid)}?ids=${messageIds.map(encodeURIComponent).join(",")}${opts?.force ? "&force=1" : ""}`,
      ),

    /** Talk Push バッファから新着取得 */
    fetchOperations: (accountId: string, cursor = 0) =>
      request<EventsPollResponse>(
        "GET",
        `/line/${accountId}/fetchOperations?cursor=${encodeURIComponent(String(cursor))}`,
      ),

    /** after より新しいメッセージ（fallback） */
    getMessageDelta: (accountId: string, chatMid: string, afterMessageId: string, limit = 25) =>
      request<MessagesDeltaResponse>(
        "GET",
        `/line/${accountId}/getMessageDelta/${encodeURIComponent(chatMid)}?after=${encodeURIComponent(afterMessageId)}&limit=${limit}`,
      ),

    /** Desktop E2EE 鍵などから復元 */
    restoreFromDesktop: (accountId: string) =>
      request<{
        ok: boolean;
        error?: string;
        imported?: number;
        skipped?: number;
        keyIds?: number[];
        seededPublicKeys?: number;
        hint?: string;
        identity?: { ok?: boolean; reason?: string; matchedKeyIds?: number[] };
      }>("POST", `/line/${accountId}/restore/desktop`),

    getRestoreStatus: (accountId: string) =>
      request<{
        ok: boolean;
        mid?: string | null;
        desktopInstalled?: boolean;
        desktopVersion?: string | null;
        keysFile?: string | null;
        keysFileExists?: boolean;
        dumpKeyCount?: number;
        dumpExtractedAt?: string | null;
        serverKeyCount?: number;
        localMatchedServerKeys?: number;
        error?: string;
      }>("GET", `/line/${accountId}/restore/status`),

    /** E2EE 自己鍵の照合状態 (#541)。mismatch は自分の鍵がサーバと不一致。 */
    getSelfKeyStatus: (accountId: string) =>
      request<{
        ok: boolean;
        mismatches?: Array<{ keyId: number | string; reason: string }>;
        unverified?: Array<{ keyId: number | string; reason: string; at: number }>;
        serverKeyIds?: number[] | null;
        matchedKeyIds?: Array<number | string>;
        error?: string;
      }>("GET", `/line/${accountId}/e2ee/self-key`),

    /** E2EE 自己鍵の再確認。送信鍵の選び直しを行い、照合状態を返す（新規登録しない）。 */
    recheckSelfKey: (accountId: string) =>
      request<{
        ok: boolean;
        identity?: {
          ok?: boolean;
          repaired?: boolean;
          keyId?: number | null;
          matchedKeyIds?: number[];
          serverLatestKeyId?: number | null;
          reason?: string;
        };
        mismatches?: Array<{ keyId: number | string; reason: string }>;
        unverified?: Array<{ keyId: number | string; reason: string; at: number }>;
        serverKeyIds?: number[] | null;
        matchedKeyIds?: Array<number | string>;
        error?: string;
      }>("POST", `/line/${accountId}/e2ee/self-key/recheck`),

    /** Windows LINE Desktop の EDB/WAL 履歴をメモリ上で確認・復元 */
    getDesktopHistoryOptions: (accountId: string) =>
      request<{
        ok: boolean;
        supported?: boolean;
        databases?: Array<{
          id: string;
          sizeBytes: number;
          modifiedAt: string;
          walSizeBytes: number;
        }>;
        error?: string;
      }>("GET", `/line/${accountId}/restore/desktop/history`),
    restoreDesktopHistory: (
      accountId: string,
      databaseId: string,
      acceptedMemoryScan: boolean,
      confirmedSameAccount: boolean,
    ) =>
      request<{
        ok: boolean;
        importedChats?: number;
        importedMessages?: number;
        oldestCreatedTimeMs?: number | null;
        newestCreatedTimeMs?: number | null;
        wal?: {
          validFrames: number;
          committedFrames: number;
          transactions: number;
          updatedPages: number;
        };
        hint?: string;
        code?: string;
        stage?: string;
        error?: string;
      }>("POST", `/line/${accountId}/restore/desktop/history`, {
        databaseId,
        acceptedMemoryScan,
        confirmedSameAccount,
      }),

    /** iOS 暗号化バックアップのデバイス一覧を取得 */
    listIosBackups: (accountId: string) =>
      request<{
        ok: boolean;
        devices?: Array<{
          udid: string;
          name: string;
          iOSVersion: string;
          deviceType: string;
          encrypted: boolean;
          passcodeSet: boolean;
        }>;
        error?: string;
      }>("GET", `/line/${accountId}/ios-backups`),

    /** iOS 暗号化バックアップからの履歴復元を開始 */
    startIosBackupRestore: (accountId: string, udid: string, password: string) =>
      request<{
        ok: boolean;
        sessionId?: string;
        error?: string;
      }>("POST", `/line/${accountId}/restore/ios-backup`, { udid, password }),

    /** iOS バックアップ復元セッションのステータス取得 */
    getIosBackupSession: (accountId: string, sessionId: string) =>
      request<{
        ok: boolean;
        session?: {
          id: string;
          status: "pending" | "running" | "completed" | "failed";
          progress: {
            stage: string;
            current: number;
            total: number;
            message: string;
            file?: string;
          } | null;
          result: {
            deviceId: string;
            backupDate: string;
            restoredAt: string;
            extracted: { lineFiles: number; databases: number };
            parsed: { chats: number; totalMessages: number };
            restoredChatMids: string[];
            media: { restored: number; skipped: number };
          } | null;
          error: string | null;
          startedAt: number;
          completedAt: number | null;
        } | null;
        error?: string;
      }>("GET", `/line/${accountId}/restore/ios-backup/${encodeURIComponent(sessionId)}`),

    /** Android naver_line DB / LEINs ZIP から履歴復元を開始 */
    startAndroidBackupRestore: (
      accountId: string,
      file: File,
      includeMedia = false,
      onProgress?: (uploadedBytes: number, totalBytes: number) => void,
    ) => uploadAndroidBackupChunked(accountId, file, includeMedia, onProgress),

    /** Android DB 復元セッションのステータス取得 */
    getAndroidBackupSession: (accountId: string, sessionId: string) =>
      request<{
        ok: boolean;
        session?: {
          id: string;
          accountId: string;
          sourceName: string;
          includeMedia: boolean;
          status: "pending" | "running" | "completed" | "failed";
          progress: {
            stage: string;
            current: number;
            total: number;
            message: string;
            file?: string;
          } | null;
          result: {
            sourceName: string;
            sourceKind: "sqlite" | "zip";
            databaseVersion: number;
            restoredAt: string;
            parsed: {
              chats: number;
              totalMessages: number;
              reactions: number;
              unsupportedReactions: number;
            };
            restoredChatMids: string[];
            merged: {
              importedChats: number;
              skippedChats: number;
              importedMessages: number;
              skippedMessages: number;
            };
            media: { restored: number; skipped: number };
          } | null;
          error: string | null;
          startedAt: number;
          completedAt: number | null;
        } | null;
        error?: string;
      }>("GET", `/line/${accountId}/restore/android-backup/${encodeURIComponent(sessionId)}`),

    /** VylineBackup: チャット一覧 + メッセージ件数（選択 UI 用） */
    backupChats: (accountId: string) =>
      request<{
        ok: boolean;
        data?: Array<{ mid: string; name: string; messageCount: number }>;
        error?: string;
      }>("GET", `/line/${accountId}/backup/chats`),

    backupCreate: (accountId: string, opts: { chatMids?: string[]; includeMedia?: boolean }) =>
      request<{
        ok: boolean;
        summary?: {
          id: string;
          createdAt: string;
          accountId: string;
          chatCount: number;
          messageCount: number;
          mediaCount: number;
          includeMedia: boolean;
          sizeBytes: number;
        };
        error?: string;
      }>("POST", `/line/${accountId}/backup/create`, opts),

    backupList: (accountId: string) =>
      request<{
        ok: boolean;
        data?: Array<{
          id: string;
          createdAt: string;
          accountId: string;
          chatCount: number;
          messageCount: number;
          mediaCount: number;
          includeMedia: boolean;
          sizeBytes: number;
        }>;
        error?: string;
      }>("GET", `/line/${accountId}/backup/list`),

    backupRestore: (
      accountId: string,
      opts: { backupId: string; chatMids?: string[]; includeMedia?: boolean },
    ) =>
      request<{
        ok: boolean;
        restoredChats?: number;
        restoredMessages?: number;
        restoredMedia?: number;
        error?: string;
      }>("POST", `/line/${accountId}/backup/restore`, opts),

    backupDelete: (accountId: string, backupId: string) =>
      request<{ ok: boolean; error?: string }>(
        "DELETE",
        `/line/${accountId}/backup/${encodeURIComponent(backupId)}`,
      ),

    /** チャット内容・アナウンスのタイミング付き詳細ログ（メディア対応） */
    messageLog: (accountId: string, limit?: number) =>
      request<{
        ok: boolean;
        data?: Array<{
          ts: string;
          tsMillis: number;
          accountId: string;
          kind: "message" | "announcement";
          direction: "in" | "out";
          chatMid: string;
          chatName?: string;
          senderMid: string;
          senderName?: string;
          contentType: string;
          text?: string | null;
          media?: {
            contentType: string;
            mediaId?: string;
            attachmentName?: string;
            durationMillis?: number;
            fileSize?: number;
            stickerId?: string;
            packageId?: string;
          };
          locKey?: string;
        }>;
        error?: string;
      }>("GET", `/line/${accountId}/log${limit ? `?limit=${limit}` : ""}`),

    call: (accountId: string, to: string, callType: "AUDIO" | "VIDEO" = "AUDIO") =>
      request<CallRouteResponse>("POST", `/line/${accountId}/call`, {
        to,
        callType,
        kind: "direct",
      }),

    callStart: (accountId: string, to: string, callType: CallType = "AUDIO") =>
      request<CallStartResponse>("POST", `/line/${accountId}/call/start`, { to, callType }),

    callEnd: (accountId: string, sessionId: string) =>
      request<{ ok: boolean; error?: string }>("POST", `/line/${accountId}/call/end`, {
        sessionId,
      }),

    callStatus: (accountId: string, sessionId: string) =>
      request<CallStatusResponse>(
        "GET",
        `/line/${accountId}/call/status?sessionId=${encodeURIComponent(sessionId)}`,
      ),

    callActive: (accountId: string) =>
      request<CallActiveResponse>("GET", `/line/${accountId}/call/active`),

    groupCall: (accountId: string, chatMid: string, callType: "AUDIO" | "VIDEO" = "AUDIO") =>
      request<CallRouteResponse>("POST", `/line/${accountId}/call`, {
        chatMid,
        callType,
        kind: "group",
      }),

    groupCallStatus: (accountId: string, chatMid: string) =>
      request<{
        ok: boolean;
        online?: boolean;
        chatMid?: string;
        hostMid?: string;
        memberMids?: string[];
        mediaType?: string;
        error?: string;
      }>("GET", `/line/${accountId}/call/group-status?chatMid=${encodeURIComponent(chatMid)}`),

    // ── LIFF 機能 ──
    liff: {
      warm: (accountId: string, app: "ladder" | "schedule" | "poll", chatMid: string) =>
        request<{ ok: boolean }>("POST", `/line/${accountId}/liff/warm`, { app, chatMid }),
    },
    ladder: {
      members: (accountId: string, chatMid: string) =>
        request<{ ok: boolean; data: unknown }>(
          "GET",
          `/line/${accountId}/ladder/members/${encodeURIComponent(chatMid)}`,
        ),
      generate: (accountId: string, chatMid: string, memberIds: string[], options: string[]) =>
        request<{ ok: boolean; data: unknown }>("POST", `/line/${accountId}/ladder/generate`, {
          chatMid,
          memberIds,
          options,
        }),
      result: (accountId: string, chatMid: string, hash: string) =>
        request<{ ok: boolean; data: unknown }>(
          "GET",
          `/line/${accountId}/ladder/result/${encodeURIComponent(chatMid)}/${hash}`,
        ),
      message: (accountId: string, chatMid: string, hash: string) =>
        request<{ ok: boolean; data: unknown }>("POST", `/line/${accountId}/ladder/message`, {
          chatMid,
          hash,
        }),
    },

    schedule: {
      create: (
        accountId: string,
        chatMid: string,
        data: { name: string; description?: string; candidates: number[]; pictureId?: number },
      ) =>
        request<{ ok: boolean; data: unknown }>("POST", `/line/${accountId}/schedule/events`, {
          chatMid,
          ...data,
        }),
      answer: (
        accountId: string,
        chatMid: string,
        eventId: string,
        answers: { candidate: number; status: string }[],
        comment?: string,
      ) =>
        request<{ ok: boolean; data: unknown }>(
          "POST",
          `/line/${accountId}/schedule/events/${eventId}/answer`,
          { chatMid, answers, comment },
        ),
      share: (
        accountId: string,
        chatMid: string,
        eventId: string,
        groupEncIds: string[],
        comment?: string,
      ) =>
        request<{ ok: boolean; data: unknown }>(
          "POST",
          `/line/${accountId}/schedule/events/${eventId}/share`,
          { chatMid, groupEncIds, comment },
        ),
      event: (accountId: string, chatMid: string, eventId: string) =>
        request<{ ok: boolean; data: unknown }>(
          "GET",
          `/line/${accountId}/schedule/events/${eventId}/${encodeURIComponent(chatMid)}`,
        ),
      groups: (accountId: string, chatMid: string) =>
        request<{ ok: boolean; data: unknown }>(
          "GET",
          `/line/${accountId}/schedule/groups/${encodeURIComponent(chatMid)}`,
        ),
      group: (accountId: string, chatMid: string) =>
        request<{ ok: boolean; data: unknown }>(
          "GET",
          `/line/${accountId}/schedule/group/${encodeURIComponent(chatMid)}`,
        ),
    },

    poll: {
      create: (
        accountId: string,
        chatMid: string,
        data: {
          title: string;
          multiple?: boolean;
          anonymous?: boolean;
          closeDate?: number;
          choiceList: { text: string }[];
        },
      ) =>
        request<{ ok: boolean; data: unknown }>("POST", `/line/${accountId}/poll/create`, {
          chatMid,
          ...data,
        }),
      vote: (accountId: string, chatMid: string, questionId: string, choiceIds: string[]) =>
        request<{ ok: boolean; data: unknown }>(
          "POST",
          `/line/${accountId}/poll/${questionId}/vote`,
          {
            chatMid,
            choiceIds,
          },
        ),
      question: (accountId: string, chatMid: string, questionId: string) =>
        request<{ ok: boolean; data: unknown }>(
          "GET",
          `/line/${accountId}/poll/${questionId}/${encodeURIComponent(chatMid)}`,
        ),
      close: (accountId: string, chatMid: string, questionId: string) =>
        request<{ ok: boolean; data: unknown }>(
          "GET",
          `/line/${accountId}/poll/${questionId}/close/${encodeURIComponent(chatMid)}`,
        ),
      announce: (accountId: string, chatMid: string, questionId: string) =>
        request<{ ok: boolean; data: unknown }>(
          "POST",
          `/line/${accountId}/poll/${questionId}/announce`,
          {
            chatMid,
          },
        ),
    },

    announce: {
      getChatRoomAnnouncements: (accountId: string, chatMid: string) =>
        request<{ ok: boolean; data: Announcement[] }>(
          "GET",
          `/line/${accountId}/getChatRoomAnnouncements/${encodeURIComponent(chatMid)}`,
        ),
      createChatRoomAnnouncement: (
        accountId: string,
        chatMid: string,
        text: string,
        messageId?: string,
      ) =>
        request<{ ok: boolean; data: { announcementSeq: string } }>(
          "POST",
          `/line/${accountId}/createChatRoomAnnouncement`,
          { chatMid, text, messageId },
        ),
      removeChatRoomAnnouncement: (accountId: string, chatMid: string, seq: string) =>
        request<{ ok: boolean; data: unknown }>(
          "DELETE",
          `/line/${accountId}/removeChatRoomAnnouncement/${encodeURIComponent(chatMid)}/${seq}`,
        ),
      create: (accountId: string, chatMid: string, text: string, messageId?: string) =>
        api.line.announce.createChatRoomAnnouncement(accountId, chatMid, text, messageId),
      remove: (accountId: string, chatMid: string, seq: string) =>
        api.line.announce.removeChatRoomAnnouncement(accountId, chatMid, seq),
    },

    notes: {
      list: (accountId: string, homeId: string) =>
        request<unknown>("GET", `/line/${accountId}/notes?homeId=${encodeURIComponent(homeId)}`),
      updates: (accountId: string, revision: number) =>
        request<unknown>(
          "POST",
          `/line/${accountId}/notes/updates?revision=${encodeURIComponent(String(revision))}`,
        ),
      get: (accountId: string, homeId: string, postId: string) =>
        request<unknown>(
          "GET",
          `/line/${accountId}/notes/${encodeURIComponent(postId)}?homeId=${encodeURIComponent(homeId)}`,
        ),
      create: (
        accountId: string,
        input: {
          homeId: string;
          text?: string;
          sharedPostId?: string;
          stickerIds?: string[];
          stickerPackageIds?: string[];
          mediaObjectIds?: string[];
          mediaObjectTypes?: string[];
          contents?: Record<string, unknown>;
          postInfo?: Record<string, unknown>;
        },
      ) => request<unknown>("POST", `/line/${accountId}/notes`, input),
      update: (
        accountId: string,
        postId: string,
        input: {
          homeId: string;
          text?: string;
          sharedPostId?: string;
          stickerIds?: string[];
          stickerPackageIds?: string[];
          mediaObjectIds?: string[];
          mediaObjectTypes?: string[];
          contents?: Record<string, unknown>;
          postInfo?: Record<string, unknown>;
        },
      ) =>
        request<unknown>("PATCH", `/line/${accountId}/notes/${encodeURIComponent(postId)}`, input),
      remove: (accountId: string, homeId: string, postId: string) =>
        request<unknown>(
          "DELETE",
          `/line/${accountId}/notes/${encodeURIComponent(postId)}?homeId=${encodeURIComponent(homeId)}`,
        ),
      share: (accountId: string, postId: string, homeId: string) =>
        request<unknown>("POST", `/line/${accountId}/notes/${encodeURIComponent(postId)}/share`, {
          homeId,
        }),
      like: (accountId: string, postId: string, homeId: string, likeType?: string) =>
        request<unknown>("POST", `/line/${accountId}/notes/${encodeURIComponent(postId)}/like`, {
          homeId,
          likeType,
        }),
      unlike: (accountId: string, postId: string, homeId: string) =>
        request<unknown>(
          "DELETE",
          `/line/${accountId}/notes/${encodeURIComponent(postId)}/like?homeId=${encodeURIComponent(homeId)}`,
        ),
      getLike: (accountId: string, postId: string, homeId: string) =>
        request<unknown>(
          "GET",
          `/line/${accountId}/notes/${encodeURIComponent(postId)}/like?homeId=${encodeURIComponent(homeId)}`,
        ),
      listLikes: (accountId: string, postId: string, homeId: string) =>
        request<unknown>(
          "GET",
          `/line/${accountId}/notes/${encodeURIComponent(postId)}/likes?homeId=${encodeURIComponent(homeId)}`,
        ),
      comment: (
        accountId: string,
        postId: string,
        homeId: string,
        text?: string,
        imageObjectId?: string,
      ) =>
        request<unknown>(
          "POST",
          `/line/${accountId}/notes/${encodeURIComponent(postId)}/comments`,
          {
            homeId,
            text,
            imageObjectId,
          },
        ),
      comments: (accountId: string, postId: string, homeId: string) =>
        request<unknown>(
          "GET",
          `/line/${accountId}/notes/${encodeURIComponent(postId)}/comments?homeId=${encodeURIComponent(homeId)}`,
        ),
      deleteComment: (accountId: string, postId: string, commentId: string, homeId: string) =>
        request<unknown>(
          "DELETE",
          `/line/${accountId}/notes/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}?homeId=${encodeURIComponent(homeId)}`,
        ),
      likeComment: (accountId: string, commentId: string, homeId: string, likeType?: string) =>
        request<unknown>(
          "POST",
          `/line/${accountId}/notes/comments/${encodeURIComponent(commentId)}/like`,
          { homeId, likeType },
        ),
      unlikeComment: (accountId: string, commentId: string, homeId: string) =>
        request<unknown>(
          "DELETE",
          `/line/${accountId}/notes/comments/${encodeURIComponent(commentId)}/like?homeId=${encodeURIComponent(homeId)}`,
        ),
      uploadMedia: (accountId: string, type: "image" | "video", blob: Blob) =>
        requestBlob<{ objId: string; objHash: string }>(
          "POST",
          `/line/${accountId}/notes/media/${type}`,
          blob,
        ),
      uploadCommentImage: (accountId: string, blob: Blob) =>
        requestBlob<{ objId: string; objHash: string }>(
          "POST",
          `/line/${accountId}/notes/comment-image`,
          blob,
        ),
    },

    albums: {
      list: (accountId: string, query: Record<string, string> = {}) => {
        const qs = new URLSearchParams(query).toString();
        return request<unknown>("GET", `/line/${accountId}/albums${qs ? `?${qs}` : ""}`);
      },
      preview: (accountId: string, chatId: string) =>
        request<unknown>(
          "GET",
          `/line/${accountId}/albums/preview?chatId=${encodeURIComponent(chatId)}`,
        ),
      create: (accountId: string, chatId: string, title: string) =>
        request<unknown>("POST", `/line/${accountId}/albums`, { chatId, title }),
      rename: (accountId: string, albumId: string, chatId: string, title: string) =>
        request<unknown>("PATCH", `/line/${accountId}/albums/${encodeURIComponent(albumId)}`, {
          chatId,
          title,
        }),
      remove: (accountId: string, albumId: string, chatId: string) =>
        request<unknown>(
          "DELETE",
          `/line/${accountId}/albums/${encodeURIComponent(albumId)}?chatId=${encodeURIComponent(chatId)}`,
        ),
      share: (accountId: string, albumId: string, chatId: string) =>
        request<unknown>("POST", `/line/${accountId}/albums/${encodeURIComponent(albumId)}/share`, {
          chatId,
        }),
      uploadMedia: (accountId: string, albumId: string, chatId: string, blob: Blob) =>
        requestBlob<{ oid: string }>(
          "POST",
          `/line/${accountId}/albums/${encodeURIComponent(albumId)}/media?chatId=${encodeURIComponent(chatId)}`,
          blob,
        ),
      addPhotos: (
        accountId: string,
        albumId: string,
        chatId: string,
        photos: Array<{
          obsResourceId: { oid: string; sid?: string; svc?: string };
          width: number;
          height: number;
          shotTime?: number;
          resourceType?: string;
        }>,
      ) =>
        request<unknown>(
          "POST",
          `/line/${accountId}/albums/${encodeURIComponent(albumId)}/photos`,
          { chatId, photos },
        ),
      deletePhotos: (accountId: string, albumId: string, chatId: string, photoIds: string[]) =>
        request<unknown>(
          "DELETE",
          `/line/${accountId}/albums/${encodeURIComponent(albumId)}/photos`,
          { chatId, photoIds },
        ),
      photos: (
        accountId: string,
        albumId: string,
        chatId: string,
        query: Record<string, string> = {},
      ) => {
        const qs = new URLSearchParams({ chatId, ...query }).toString();
        return request<unknown>(
          "GET",
          `/line/${accountId}/albums/${encodeURIComponent(albumId)}/photos?${qs}`,
        );
      },
      mediaUrl: (
        accountId: string,
        albumId: string,
        oid: string,
        chatId: string,
        mediaType: "image" | "video" = "image",
      ) =>
        `/api/line/${accountId}/albums/${encodeURIComponent(albumId)}/media/${encodeURIComponent(oid)}?${new URLSearchParams({ chatId, mediaType })}`,
    },
  },
  debug: {
    health: () =>
      request<{
        ok: boolean;
        uptime: number;
        memory: {
          rssBytes: number;
          heapUsedBytes: number;
          externalBytes: number;
          arrayBuffersBytes: number;
        };
        cpu: { userSeconds: number; systemSeconds: number };
      }>("GET", "/debug/health"),

    tokens: () => request<{ ok: boolean; tokens: Record<string, unknown> }>("GET", "/debug/tokens"),
  },
  settings: {
    account: (mid: string) =>
      request<{ ok: boolean; settings: AccountSettings }>(
        "GET",
        `/settings/accounts/${encodeURIComponent(mid)}`,
      ),
    saveAccount: (mid: string, settings: Partial<AccountSettings>) =>
      request<{ ok: boolean; settings: AccountSettings }>(
        "PUT",
        `/settings/accounts/${encodeURIComponent(mid)}`,
        settings,
      ),
    saveSetup: (mid: string, step: number, settings: Partial<AccountSettings>) =>
      request<{ ok: boolean; settings: AccountSettings }>(
        "PATCH",
        `/settings/accounts/${encodeURIComponent(mid)}/setup`,
        { step, settings },
      ),
  },
  handoff: {
    inspect: (mid: string, archiveBase64: string) =>
      request<{
        ok: boolean;
        error?: string;
        files?: string[];
        matchesCurrentAccount?: boolean;
        manifest?: {
          source: { platform: "desktop" | "web"; appVersion: string; schemaVersion: number };
          createdAt: string;
        };
      }>("POST", `/handoff/${encodeURIComponent(mid)}/inspect`, { archiveBase64 }),
    export: (mid: string) =>
      request<{ ok: boolean; filename: string; archiveBase64: string; manifest: unknown }>(
        "POST",
        `/handoff/${encodeURIComponent(mid)}/export`,
        {},
        { "x-vyline-platform": "desktop" },
      ),
    import: (mid: string, archiveBase64: string, mode: "overwrite" | "merge" | "cancel") =>
      request<{ ok: boolean; imported: string[]; manifest: unknown }>(
        "POST",
        `/handoff/${encodeURIComponent(mid)}/import`,
        { archiveBase64, mode },
      ),
  },
  diagnostics: {
    status: (mid: string) =>
      request<{
        ok: boolean;
        status: {
          enabled: boolean;
          retentionDays: number;
          level: "error" | "warn" | "info" | "debug";
          allowAutoShare: boolean;
          sizeBytes: number;
          entryCount: number;
        };
      }>("GET", `/diagnostics/${encodeURIComponent(mid)}/status`),
    configure: (
      mid: string,
      patch: Partial<{
        enabled: boolean;
        retentionDays: number;
        level: "error" | "warn" | "info" | "debug";
        allowAutoShare: boolean;
      }>,
    ) =>
      request<{
        ok: boolean;
        status: {
          enabled: boolean;
          retentionDays: number;
          level: "error" | "warn" | "info" | "debug";
          allowAutoShare: boolean;
          sizeBytes: number;
          entryCount: number;
        };
      }>("PATCH", `/diagnostics/${encodeURIComponent(mid)}/status`, patch),
    list: (mid: string) =>
      request<{ ok: boolean; entries: unknown[] }>(
        "GET",
        `/diagnostics/${encodeURIComponent(mid)}`,
      ),
    clear: (mid: string) =>
      request<{ ok: boolean }>("DELETE", `/diagnostics/${encodeURIComponent(mid)}`),
    export: (mid: string) =>
      request<{ ok: boolean; content: string }>(
        "GET",
        `/diagnostics/${encodeURIComponent(mid)}/export`,
      ),
    issuePreview: (
      mid: string,
      input: { summary?: string; reproduction?: string; expected?: string; actual?: string } = {},
    ) =>
      request<{
        ok: boolean;
        preview: {
          title: string;
          report: string;
          occurredAt: string;
          delivery: "github" | "copy";
          issueUrl?: string;
        };
      }>("POST", `/diagnostics/${encodeURIComponent(mid)}/issue-preview`, input),
  },
};
