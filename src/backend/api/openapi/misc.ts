/** openapi/misc.ts — misc ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, chatMid, pathParam, jsonRes, okRes, body } from "./helpers.js";

export const miscRoutes: Array<[string, Method, OpSpec]> = [
  // ── misc (Vyline 拡張) ──────────────────────────────────
  [
    "/api/line/{accountId}/log",
    "get",
    {
      op: "getDebugLog",
      summary: "チャット詳細ログ閲覧",
      tags: ["misc"],
      params: [acc],
      responses: { "200": jsonRes("JSONL ログ") },
    },
  ],
  [
    "/api/line/{accountId}/feature-locks",
    "get",
    {
      op: "getFeatureLocks",
      summary: "機能ロック状態取得",
      tags: ["misc"],
      params: [acc],
      responses: { "200": jsonRes("ロック状態") },
    },
  ],
  [
    "/api/line/{accountId}/feature-locks/create-group-ban",
    "delete",
    {
      op: "releaseCreateGroupBan",
      summary: "グループ作成禁止解除",
      description: "自己責任オプション",
      tags: ["misc"],
      params: [acc],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/setNotificationsEnabled",
    "post",
    {
      op: "setNotificationsEnabled",
      summary: "通知設定更新",
      tags: ["misc"],
      params: [acc],
      requestBody: body([], {}),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/proxy",
    "get",
    {
      op: "getProxySettings",
      summary: "プロキシ設定取得",
      tags: ["misc"],
      params: [acc],
      responses: { "200": jsonRes("設定") },
    },
  ],
  [
    "/api/line/{accountId}/proxy",
    "put",
    {
      op: "setProxySettings",
      summary: "プロキシ設定更新",
      tags: ["misc"],
      params: [acc],
      requestBody: body([], {}),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/liff/warm",
    "post",
    {
      op: "warmLiff",
      summary: "LIFF ウォームアップ",
      tags: ["misc"],
      params: [acc],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/restore",
    "post",
    {
      op: "restoreSession",
      summary: "セッション復元",
      tags: ["misc"],
      params: [acc],
      responses: { "200": jsonRes("復元結果") },
    },
  ],
  [
    "/api/line/{accountId}/e2ee/self-key",
    "get",
    {
      op: "getSelfKeyStatus",
      summary: "E2EE 自己鍵の照合状態を取得",
      description:
        "Vyline 拡張。#541 の e2ee:keyMismatch / e2ee:keyUnverified の現在状態。保存鍵とサーバ登録鍵を再照合する。",
      tags: ["misc"],
      params: [acc],
      responses: { "200": jsonRes("自己鍵の照合状態") },
    },
  ],
  [
    "/api/line/{accountId}/e2ee/self-key/recheck",
    "post",
    {
      op: "recheckSelfKey",
      summary: "E2EE 自己鍵の再確認",
      description:
        "Vyline 拡張。ensureValidE2EEIdentity を再実行し（新規登録しない）、照合状態を返す。",
      tags: ["misc"],
      params: [acc],
      responses: { "200": jsonRes("再確認結果と照合状態") },
    },
  ],
  [
    "/api/line/{accountId}/restore/desktop",
    "post",
    {
      op: "restoreFromDesktop",
      summary: "LINE Desktop からの鍵 import / 復元",
      tags: ["misc"],
      params: [acc],
      responses: { "200": jsonRes("復元結果") },
    },
  ],
  [
    "/api/line/{accountId}/restore/status",
    "get",
    {
      op: "getRestoreStatus",
      summary: "復元ステータス取得",
      tags: ["misc"],
      params: [acc],
      responses: { "200": jsonRes("ステータス") },
    },
  ],
  [
    "/api/line/{accountId}/restore/desktop/history",
    "get",
    {
      op: "getDesktopHistoryOptions",
      summary: "LINE Desktop の履歴データ候補を取得",
      tags: ["misc"],
      params: [acc],
      responses: { "200": jsonRes("Desktop EDB/WAL のメタデータ候補") },
    },
  ],
  [
    "/api/line/{accountId}/restore/desktop/history",
    "post",
    {
      op: "restoreDesktopHistory",
      summary: "LINE Desktop の履歴を差分復元",
      tags: ["misc"],
      params: [acc],
      requestBody: body(["databaseId", "acceptedMemoryScan", "confirmedSameAccount"], {
        databaseId: { type: "string" },
        acceptedMemoryScan: { type: "boolean" },
        confirmedSameAccount: { type: "boolean" },
      }),
      responses: { "200": jsonRes("差分復元結果") },
    },
  ],
  [
    "/api/line/{accountId}/ladder/members/{chatMid}",
    "get",
    {
      op: "getLadderMembers",
      summary: "階段（人数確認）メンバー取得",
      tags: ["misc"],
      params: [acc, chatMid],
      responses: { "200": jsonRes("メンバー配列") },
    },
  ],
  [
    "/api/line/{accountId}/ladder/generate",
    "post",
    {
      op: "generateLadder",
      summary: "階段生成",
      tags: ["misc"],
      params: [acc],
      requestBody: body(["chatMid"], { chatMid: { type: "string" } }),
      responses: { "200": jsonRes("ハッシュ") },
    },
  ],
  [
    "/api/line/{accountId}/ladder/result/{chatMid}/{hash}",
    "get",
    {
      op: "getLadderResult",
      summary: "階段結果取得",
      tags: ["misc"],
      params: [acc, chatMid, pathParam("hash", "生成ハッシュ")],
      responses: { "200": jsonRes("結果画像") },
    },
  ],
  [
    "/api/line/{accountId}/ladder/message",
    "post",
    {
      op: "sendLadderMessage",
      summary: "階段メッセージ送信",
      tags: ["misc"],
      params: [acc],
      requestBody: body(["chatMid"], { chatMid: { type: "string" }, hash: { type: "string" } }),
      responses: { "200": okRes() },
    },
  ],
];
