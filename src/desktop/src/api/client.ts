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

import type { AccountSettings, Preferences } from "@vyline/types";

import type { accountSettingsRouter } from "../../../backend/api/accountSettings.js";
import type { agentIRouter } from "../../../backend/api/agentI.js";
import type { authRouter } from "../../../backend/api/auth.js";
import type { debugRouter } from "../../../backend/api/debug.js";
import type { diagnosticsRouter } from "../../../backend/api/diagnostics.js";
import type { handoffRouter } from "../../../backend/api/handoff.js";
import type { pluginsApi } from "../../../backend/api/plugins.js";
import type { pushRouter } from "../../../backend/api/push.js";
import type { subdeviceRouter } from "../../../backend/api/subdevices.js";
import type { updaterRouter } from "../../../backend/api/updater.js";
import type { AgentIHistoryItem } from "../../../backend/service/agentIService.js";
import { rpc, rpcJson } from "./http.js";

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
const auth = rpc<typeof authRouter>("/auth");
const debug = rpc<typeof debugRouter>("/debug");
const diagnostics = rpc<typeof diagnosticsRouter>("/diagnostics");
const handoff = rpc<typeof handoffRouter>("/handoff");
const plugins = rpc<typeof pluginsApi>("/plugins");
const push = rpc<typeof pushRouter>("/push");
const subdevices = rpc<typeof subdeviceRouter>("/auth/subdevices");
const updater = rpc<typeof updaterRouter>("/updater");
// hc は param を URL エンコードしない。
const idParam = (id: string) => ({ id: encodeURIComponent(id) });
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
    remove: (id: string) => rpcJson(subdevices[":id"].$delete({ param: idParam(id) })),
    block: (id: string) => rpcJson(subdevices[":id"].block.$post({ param: idParam(id) })),
    unblock: (id: string) => rpcJson(subdevices[":id"].block.$delete({ param: idParam(id) })),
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
    loginEmail: (json: { accountId: string; email: string; password: string }) =>
      rpcJson(auth.login.email.$post({ json })),
    loginEmailPoll: (accountId: string) =>
      rpcJson(auth.login.email[":id"].$get({ param: idParam(accountId) })),
    loginQrStart: (accountId: string) => rpcJson(auth.login.qr.$post({ json: { accountId } })),
    loginQrPoll: (accountId: string) =>
      rpcJson(auth.login.qr[":id"].$get({ param: idParam(accountId) })),
    contentQrStart: (accountId: string) => rpcJson(auth.content.qr.$post({ json: { accountId } })),
    contentQrPoll: (accountId: string) =>
      rpcJson(auth.content.qr[":id"].$get({ param: idParam(accountId) })),
    loginToken: (json: {
      accountId: string;
      authToken: string;
      deviceMode?: "IOS" | "IOSIPAD" | "ANDROIDSECONDARY" | "DESKTOPWIN" | "DESKTOPMAC";
    }) => rpcJson(auth.login.token.$post({ json })),
    getToken: (accountId: string) => rpcJson(auth.token[":id"].$get({ param: idParam(accountId) })),
    restore: (accountId: string) => rpcJson(auth.restore.$post({ json: { accountId } })),
    switch_: (accountId: string) =>
      rpcJson(auth.switch[":id"].$post({ param: idParam(accountId) })),
    accounts: () => rpcJson(auth.accounts.$get()),
    windowsLineTokens: () => rpcJson(auth["windows-line-tokens"].$get()),
    importWindowsLineToken: (json: { accountId: string; scanId: string; candidateIndex: number }) =>
      rpcJson(auth["windows-line-tokens"].import.$post({ json })),
    sessions: () => rpcJson(auth.sessions.$get()),
    logout: (accountId: string) => rpcJson(auth.logout[":id"].$post({ param: idParam(accountId) })),
    deleteSession: (accountId: string, opts?: { logout?: boolean }) =>
      rpcJson(
        auth.sessions[":id"].$delete({
          param: idParam(accountId),
          query: opts?.logout ? { logout: "1" } : {},
        }),
      ),
    deleteAccount: (accountId: string) =>
      rpcJson(auth.accounts[":id"].$delete({ param: idParam(accountId) })),
  },
  push: {
    vapidPublicKey: (accountId: string) =>
      rpcJson(push[":accountId"]["vapid-public-key"].$get({ param: accountParam(accountId) })),
    subscribe: (
      accountId: string,
      json: {
        endpoint: string;
        keys: { p256dh: string; auth: string };
        hideContent?: boolean | undefined;
        mutedChatIds?: string[] | undefined;
      },
    ) => rpcJson(push[":accountId"].subscribe.$post({ param: accountParam(accountId), json })),
    unsubscribe: (accountId: string, endpoint: string) =>
      rpcJson(
        push[":accountId"].unsubscribe.$post({
          param: accountParam(accountId),
          json: { endpoint },
        }),
      ),
  },
  plugins: {
    // 403 を画面で見分けるので、応答をそのまま返す
    list: () => plugins.index.$get(),
    install: (file: Blob) =>
      rpcJson(
        plugins.install.$post(undefined, {
          headers: { "Content-Type": "application/zip" },
          init: { body: file },
        }),
      ),
    enable: (id: string) => rpcJson(plugins[":id"].enable.$post({ param: idParam(id) })),
    disable: (id: string) => rpcJson(plugins[":id"].disable.$post({ param: idParam(id) })),
    remove: (id: string) => rpcJson(plugins[":id"].$delete({ param: idParam(id) })),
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
    preferences: (mid: string) =>
      rpcJson(accountSettings[":mid"].preferences.$get({ param: midParam(mid) })),
    importPreferences: (mid: string, preferences: Preferences) =>
      rpcJson(
        accountSettings[":mid"].preferences.import.$post({
          param: midParam(mid),
          json: { preferences },
        }),
      ),
    // 送り直しても通らない応答 (400 など) を見分けるので、応答をそのまま返す
    savePreferences: (mid: string, json: Preferences) =>
      accountSettings[":mid"].preferences.$patch({ param: midParam(mid), json }),
    chatImage: (mid: string) =>
      rpcJson(accountSettings[":mid"]["chat-image"].$get({ param: midParam(mid) })),
    saveChatImage: (mid: string, image: string, onlyMissing = false) =>
      accountSettings[":mid"]["chat-image"].$put({
        param: midParam(mid),
        json: { image, onlyMissing },
      }),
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
    list: (mid: string) => rpcJson(diagnostics[":mid"].$get({ param: midParam(mid), query: {} })),
    clear: (mid: string) => rpcJson(diagnostics[":mid"].$delete({ param: midParam(mid) })),
    export: (mid: string) => rpcJson(diagnostics[":mid"].export.$get({ param: midParam(mid) })),
    issuePreview: (mid: string) =>
      rpcJson(diagnostics[":mid"]["issue-preview"].$post({ param: midParam(mid), json: {} })),
  },
};
