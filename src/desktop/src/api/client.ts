/**
 * api/client.ts
 *
 * backend への HTTP クライアント。集約モジュール。
 * 開発時は scripts/dev.ts が /api/* を http://127.0.0.1:3001 へ中継する。
 * 型は @vyline/types から import する。
 *
 * `api.line` の実装は機能別に api/line/*.ts へ分割されている。
 * トランスポート層（認証ヘッダ・JSON/バイナリ送受信）は api/http.ts。
 * ここでは各モジュールを合成して従来と同じ `api` オブジェクトを作るだけ。
 * 挙動は分割前と同一。
 */

import type {
  AccountsResponse,
  SessionsResponse,
  LoginResult,
  QrPollResponse,
  EmailPollResponse,
  AccountSettings,
} from "@vyline/types";

import { request } from "./http.js";

export { captureBackendFetch, ensureSubdeviceAuthCookies } from "./http.js";
export type { Announcement } from "./line/announce.js";

import { lineSquare } from "./line/square.js";
import { lineChats } from "./line/chats.js";
import { lineSend } from "./line/send.js";
import { lineManage } from "./line/manage.js";
import { lineRead } from "./line/read.js";
import { lineRestore } from "./line/restore.js";
import { lineBackup } from "./line/backup.js";
import { lineCall } from "./line/call.js";
import { lineLiff, lineLadder, lineSchedule, linePoll } from "./line/liff.js";
import { lineAnnounce } from "./line/announce.js";
import { lineNotes } from "./line/notes.js";
import { lineAlbums } from "./line/albums.js";

interface AgentIHistoryItem {
  role: "user" | "assistant";
  text: string;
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
    ...lineSquare,
    ...lineChats,
    ...lineSend,
    ...lineManage,
    ...lineRead,
    ...lineRestore,
    ...lineBackup,
    ...lineCall,
    liff: lineLiff,
    ladder: lineLadder,
    schedule: lineSchedule,
    poll: linePoll,
    announce: lineAnnounce,
    notes: lineNotes,
    albums: lineAlbums,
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
