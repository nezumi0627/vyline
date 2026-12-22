/** openapi/session.ts — session ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, error, jsonRes, okRes, body, binaryBody } from "./helpers.js";

export const sessionRoutes: Array<[string, Method, OpSpec]> = [
  // ── session ─────────────────────────────────────────────
  [
    "/healthz",
    "get",
    { op: "healthz", summary: "ヘルスチェック", tags: ["session"], responses: { "200": okRes() } },
  ],
  [
    "/api/auth/accounts",
    "get",
    {
      op: "listAccounts",
      summary: "登録済みアカウント一覧",
      tags: ["session"],
      responses: { "200": jsonRes("アカウント配列") },
    },
  ],
  [
    "/api/line/{accountId}/getProfile",
    "get",
    {
      op: "getProfile",
      summary: "自分のプロフィール取得",
      description: "LINE: TalkService.getProfile",
      tags: ["session"],
      params: [acc],
      responses: {
        "200": jsonRes("プロフィール"),
        "401": { description: "未ログイン", content: { "application/json": { schema: error } } },
      },
    },
  ],
  [
    "/api/line/{accountId}/updateProfileAttributes",
    "patch",
    {
      op: "updateProfileAttributes",
      summary: "プロフィール属性更新",
      description: "LINE: TalkService.updateProfileAttributes",
      tags: ["session"],
      params: [acc],
      requestBody: body([], {
        displayName: { type: "string" },
        statusMessage: { type: "string" },
        phoneticName: { type: "string" },
        musicProfile: { type: "string" },
      }),
      responses: { "200": jsonRes("プロフィール") },
    },
  ],
  [
    "/api/line/{accountId}/profile/image",
    "post",
    {
      op: "updateProfileImage",
      summary: "プロフィール画像更新",
      description: "LINE: updateProfileAttributes + OBS uploadMediaByE2EE",
      tags: ["session"],
      params: [acc],
      requestBody: binaryBody("画像バイナリ（最大16MiB）", "image/*"),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/profile/background",
    "post",
    {
      op: "updateProfileBackground",
      summary: "プロフィール背景画像更新",
      tags: ["session"],
      params: [acc],
      requestBody: binaryBody("画像バイナリ（最大16MiB）", "image/*"),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/bootstrap",
    "get",
    {
      op: "bootstrap",
      summary: "起動時一括 hydrate（チャット + 直近メッセージ）",
      description: "Vyline 拡張。getAllChatMids + getPreviousMessagesV2WithRequest の複合",
      tags: ["chats"],
      params: [acc],
      responses: { "200": jsonRes("BootstrapPayload") },
    },
  ],
  [
    "/api/line/{accountId}/fetchOperations",
    "get",
    {
      op: "fetchOperations",
      summary: "イベントポーリング（Talk Push バッファから取得）",
      description: "Vyline 拡張。LINE long-polling (fetchOperations) 相当の差分取得",
      tags: ["session"],
      params: [acc],
      responses: { "200": jsonRes("イベント配列") },
    },
  ],
  [
    "/api/line/{accountId}/events/stream",
    "get",
    {
      op: "eventsStream",
      summary: "イベント新着の SSE push 通知（seq のみ。本文は fetchOperations で取得）",
      description: "Vyline 拡張。イベントの定期ポーリングを置き換える text/event-stream",
      tags: ["session"],
      params: [acc],
      responses: {
        "200": {
          description: "SSE ストリーム（hello / events / heartbeat frame。data は { seq }）",
          content: { "text/event-stream": { schema: { type: "string" } } },
        },
      },
    },
  ],
];
