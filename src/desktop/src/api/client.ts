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

import type { accountSettingsRouter } from "../../../backend/api/accountSettings.js";
import type { agentIRouter } from "../../../backend/api/agentI.js";
import type { debugRouter } from "../../../backend/api/debug.js";
import type { diagnosticsRouter } from "../../../backend/api/diagnostics.js";
import type { handoffRouter } from "../../../backend/api/handoff.js";
import type { subdeviceRouter } from "../../../backend/api/subdevices.js";
import type { updaterRouter } from "../../../backend/api/updater.js";
import type { AgentIHistoryItem } from "../../../backend/service/agentIService.js";
import { request, rpc, rpcJson } from "./http.js";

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

const accountSettings = rpc<typeof accountSettingsRouter>("/settings/accounts");
const agentI = rpc<typeof agentIRouter>("/beta/agent-i");
const debug = rpc<typeof debugRouter>("/debug");
const diagnostics = rpc<typeof diagnosticsRouter>("/diagnostics");
const handoff = rpc<typeof handoffRouter>("/handoff");
const subdevices = rpc<typeof subdeviceRouter>("/auth/subdevices");
const updater = rpc<typeof updaterRouter>("/updater");
// hc は param を URL エンコードしない。
const midParam = (mid: string) => ({ mid: encodeURIComponent(mid) });
const accountParam = (accountId: string) => ({ accountId: encodeURIComponent(accountId) });

// ─── api ──────────────────────────────────────

export const api = {
  updater: {
    capability: () => rpcJson(updater.capability.$get()),
    launchInstaller: (version: string, channel: "stable" | "beta") =>
      rpcJson(updater.launch.$post({ json: { version, channel } })),
  },
  subdevices: {
    createPairing: (accountId: string, origin?: string) =>
      rpcJson(subdevices.pairing.$post({ json: { accountId, origin } })),
    list: () => rpcJson(subdevices.index.$get()),
    remove: (id: string) =>
      rpcJson(subdevices[":id"].$delete({ param: { id: encodeURIComponent(id) } })),
    block: (id: string) =>
      rpcJson(subdevices[":id"].block.$post({ param: { id: encodeURIComponent(id) } })),
    unblock: (id: string) =>
      rpcJson(subdevices[":id"].block.$delete({ param: { id: encodeURIComponent(id) } })),
    pairingInfo: (token: string) =>
      rpcJson(subdevices.pairing[":token"].$get({ param: { token: encodeURIComponent(token) } })),
    complete: (token: string, name: string, platform: "ios" | "android" | "web" | "unknown") =>
      rpcJson(
        subdevices.pairing[":token"].complete.$post({
          param: { token: encodeURIComponent(token) },
          json: { name, platform },
        }),
      ),
    heartbeat: (sessionToken: string) =>
      rpcJson(
        subdevices.heartbeat.$post(undefined, {
          headers: { Authorization: `Bearer ${sessionToken}` },
        }),
      ),
  },
  agentI: {
    chat: (
      accountId: string,
      prompt: string,
      history?: AgentIHistoryItem[],
      authMode?: "anonymous" | "authenticated",
    ) =>
      rpcJson(
        agentI[":accountId"].chat.$post({
          param: accountParam(accountId),
          json: { prompt, history, authMode },
        }),
      ),
    credentialStatus: (accountId: string) =>
      rpcJson(agentI[":accountId"].credentials.$get({ param: accountParam(accountId) })),
    setYahooCookie: (accountId: string, yahooCookie: string) =>
      rpcJson(
        agentI[":accountId"].credentials.$put({
          param: accountParam(accountId),
          json: { yahooCookie },
        }),
      ),
    clearYahooCookie: (accountId: string) =>
      rpcJson(agentI[":accountId"].credentials.$delete({ param: accountParam(accountId) })),
    reset: (accountId: string) =>
      rpcJson(agentI[":accountId"].session.$delete({ param: accountParam(accountId) })),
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
    health: () => rpcJson(debug.health.$get()),

    tokens: () => rpcJson(debug.tokens.$get()),
  },
  settings: {
    account: (mid: string) => rpcJson(accountSettings[":mid"].$get({ param: midParam(mid) })),
    saveAccount: (mid: string, json: Partial<AccountSettings>) =>
      rpcJson(accountSettings[":mid"].$put({ param: midParam(mid), json })),
    saveSetup: (mid: string, step: number, settings: Partial<AccountSettings>) =>
      rpcJson(
        accountSettings[":mid"].setup.$patch({ param: midParam(mid), json: { step, settings } }),
      ),
  },
  handoff: {
    inspect: (mid: string, archiveBase64: string) =>
      rpcJson(handoff[":mid"].inspect.$post({ param: midParam(mid), json: { archiveBase64 } })),
    export: (mid: string) =>
      rpcJson(
        handoff[":mid"].export.$post(
          { param: midParam(mid) },
          { headers: { "x-vyline-platform": "desktop" } },
        ),
      ),
    import: (mid: string, archiveBase64: string, mode: "overwrite" | "merge" | "cancel") =>
      rpcJson(
        handoff[":mid"].import.$post({ param: midParam(mid), json: { archiveBase64, mode } }),
      ),
  },
  diagnostics: {
    status: (mid: string) => rpcJson(diagnostics[":mid"].status.$get({ param: midParam(mid) })),
    configure: (mid: string, json: Partial<AccountSettings["debug"]>) =>
      rpcJson(diagnostics[":mid"].status.$patch({ param: midParam(mid), json })),
    list: (mid: string) => rpcJson(diagnostics[":mid"].$get({ param: midParam(mid) })),
    clear: (mid: string) => rpcJson(diagnostics[":mid"].$delete({ param: midParam(mid) })),
    export: (mid: string) => rpcJson(diagnostics[":mid"].export.$get({ param: midParam(mid) })),
    issuePreview: (mid: string) =>
      rpcJson(diagnostics[":mid"]["issue-preview"].$post({ param: midParam(mid) })),
  },
};
