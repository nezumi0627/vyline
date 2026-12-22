/** openapi/backup.ts — backup ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, chatMid, pathParam, queryParam, ok, error, jsonRes, okRes, body } from "./helpers.js";

export const backupRoutes: Array<[string, Method, OpSpec]> = [
  // ── backup / storage ────────────────────────────────────
  [
    "/api/line/{accountId}/backup/chats",
    "get",
    {
      op: "listBackupChats",
      summary: "バックアップ対象チャット選択用リスト",
      tags: ["backup"],
      params: [acc],
      responses: { "200": jsonRes("チャット配列") },
    },
  ],
  [
    "/api/line/{accountId}/backup/create",
    "post",
    {
      op: "createBackup",
      summary: "バックアップスナップショット作成",
      tags: ["backup"],
      params: [acc],
      requestBody: body([], {
        includeMedia: { type: "boolean" },
        chatMids: { type: "array", items: { type: "string" } },
      }),
      responses: { "200": jsonRes("作成結果") },
    },
  ],
  [
    "/api/line/{accountId}/backup/list",
    "get",
    {
      op: "listBackups",
      summary: "バックアップ一覧",
      tags: ["backup"],
      params: [acc],
      responses: { "200": jsonRes("バックアップ配列") },
    },
  ],
  [
    "/api/line/{accountId}/backup/restore",
    "post",
    {
      op: "restoreBackup",
      summary: "バックアップ復元",
      tags: ["backup"],
      params: [acc],
      requestBody: body([], {
        backupId: { type: "string" },
        mode: { type: "string", enum: ["all", "selected"] },
        includeMedia: { type: "boolean" },
        chatMids: { type: "array", items: { type: "string" } },
      }),
      responses: { "200": jsonRes("復元結果") },
    },
  ],
  [
    "/api/line/{accountId}/backup/{backupId}",
    "delete",
    {
      op: "deleteBackup",
      summary: "バックアップ削除",
      tags: ["backup"],
      params: [acc, pathParam("backupId", "バックアップ ID")],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/ios-backups",
    "get",
    {
      op: "listIosBackups",
      summary: "ローカル iOS バックアップ一覧",
      description: "Vyline 拡張。内部 backupRoot は応答から除外する",
      tags: ["backup"],
      params: [acc],
      responses: { "200": jsonRes("{ ok, devices }") },
    },
  ],
  [
    "/api/line/{accountId}/restore/ios-backup",
    "post",
    {
      op: "startIosBackupRestore",
      summary: "iOS バックアップ復元を開始",
      tags: ["backup"],
      params: [acc],
      requestBody: body(["udid", "password"], {
        udid: { type: "string" },
        password: { type: "string" },
      }),
      responses: {
        "200": jsonRes("{ ok, sessionId }"),
        "400": {
          description: "udid または password が不足",
          content: { "application/json": { schema: error } },
        },
      },
    },
  ],
  [
    "/api/line/{accountId}/restore/ios-backup/{sessionId}",
    "get",
    {
      op: "getIosBackupRestoreStatus",
      summary: "iOS バックアップ復元状態を取得",
      tags: ["backup"],
      params: [acc, pathParam("sessionId", "復元セッション ID")],
      responses: {
        "200": jsonRes("{ ok, session }"),
        "404": {
          description: "復元セッションがない",
          content: { "application/json": { schema: error } },
        },
      },
    },
  ],
  [
    "/api/line/{accountId}/restore/android-backup",
    "post",
    {
      op: "startAndroidBackupRestore",
      summary: "Android バックアップ復元を開始",
      description:
        "raw body。X-Vyline-Backup-Name 省略時は naver_line、includeMedia=1 でメディアを含める",
      tags: ["backup"],
      params: [
        acc,
        queryParam("includeMedia", "1 の場合メディアも復元"),
        {
          name: "X-Vyline-Backup-Name",
          in: "header",
          required: false,
          schema: { type: "string", default: "naver_line" },
        },
      ],
      requestBody: {
        required: true,
        content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
      },
      responses: {
        "200": jsonRes("{ ok, sessionId }"),
        "400": {
          description: "バックアップ body がない",
          content: { "application/json": { schema: error } },
        },
      },
    },
  ],
  [
    "/api/line/{accountId}/restore/android-backup/chunked",
    "post",
    {
      op: "createAndroidBackupChunkUpload",
      summary: "Android バックアップの分割アップロードを開始",
      tags: ["backup"],
      params: [acc],
      requestBody: body([], {
        sourceName: { type: "string", default: "naver_line" },
        includeMedia: { type: "boolean", default: false },
        expectedBytes: { type: "number", default: 0 },
      }),
      responses: { "200": jsonRes("{ ok, uploadId, ... }") },
    },
  ],
  [
    "/api/line/{accountId}/restore/android-backup/chunked/{uploadId}/chunks/{index}",
    "post",
    {
      op: "appendAndroidBackupChunk",
      summary: "Android バックアップの分割データを追加",
      tags: ["backup"],
      params: [
        acc,
        pathParam("uploadId", "分割アップロード ID"),
        pathParam("index", "チャンク番号"),
      ],
      requestBody: {
        required: true,
        content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
      },
      responses: {
        "200": jsonRes("チャンク受領結果"),
        "400": {
          description: "chunk body がない",
          content: { "application/json": { schema: error } },
        },
      },
    },
  ],
  [
    "/api/line/{accountId}/restore/android-backup/chunked/{uploadId}/complete",
    "post",
    {
      op: "completeAndroidBackupChunkUpload",
      summary: "Android バックアップの分割アップロードを完了",
      tags: ["backup"],
      params: [acc, pathParam("uploadId", "分割アップロード ID")],
      responses: { "200": jsonRes("{ ok, sessionId }") },
    },
  ],
  [
    "/api/line/{accountId}/restore/android-backup/{sessionId}",
    "get",
    {
      op: "getAndroidBackupRestoreStatus",
      summary: "Android バックアップ復元状態を取得",
      tags: ["backup"],
      params: [acc, pathParam("sessionId", "復元セッション ID")],
      responses: {
        "200": jsonRes("{ ok, session }"),
        "404": {
          description: "復元セッションがない",
          content: { "application/json": { schema: error } },
        },
      },
    },
  ],
  [
    "/api/line/{accountId}/credentials/handoff/export",
    "post",
    {
      op: "exportCredentialHandoff",
      summary: "認証情報を暗号化引き継ぎファイルとして書き出す",
      description:
        "通常の VylineBackup とは分離。パスフレーズは保存しない。新規作成は12文字以上・2種類以上の文字種が必要。8〜11文字の旧バンドルの読み取りは維持する。",
      tags: ["credentials"],
      params: [acc],
      requestBody: body(["passphrase"], { passphrase: { type: "string", minLength: 12 } }),
      responses: { "200": jsonRes("暗号化 credential handoff bundle") },
    },
  ],
  [
    "/api/line/{accountId}/credentials/handoff/import",
    "post",
    {
      op: "importCredentialHandoff",
      summary: "暗号化認証情報を指定アカウントへ復元",
      tags: ["credentials"],
      params: [acc],
      requestBody: body(["passphrase", "bundle"], {
        passphrase: { type: "string", minLength: 8 },
        bundle: { type: "object" },
      }),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/credentials/channel/{channelId}/reissue",
    "post",
    {
      op: "reissueChannelToken",
      summary: "チャネルトークンを明示的に再発行",
      description: "新しいトークン値そのものは API 応答へ返さない。",
      tags: ["credentials"],
      params: [acc, pathParam("channelId", "LINE Channel ID")],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/vyline/cache",
    "get",
    {
      op: "getStorageUsage",
      summary: "プロフィールキャッシュ",
      tags: ["storage"],
      params: [acc],
      responses: { "200": jsonRes("使用量サマリ") },
    },
  ],
  [
    "/api/line/{accountId}/vyline/cache",
    "delete",
    {
      op: "clearCache",
      summary: "再取得可能なキャッシュを削除",
      tags: ["storage"],
      params: [acc],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/vyline/cache/cdn",
    "delete",
    {
      op: "clearCdnCache",
      summary: "CDN キャッシュ削除",
      tags: ["storage"],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/vyline/cache/icons",
    "delete",
    {
      op: "clearIconCache",
      summary: "アイコンキャッシュ削除",
      tags: ["storage"],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/vyline/warm",
    "post",
    {
      op: "warmCache",
      summary: "キャッシュウォーム",
      tags: ["storage"],
      params: [acc],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/vyline/storage",
    "get",
    {
      op: "getVylineStorageInfo",
      summary: "Vyline ストレージ情報",
      tags: ["storage"],
      responses: { "200": jsonRes("ストレージ情報") },
    },
  ],
  [
    "/api/line/{accountId}/vyline/saved-media",
    "delete",
    {
      op: "clearSavedMedia",
      summary: "保存メディア全削除",
      tags: ["storage"],
      params: [acc],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/vyline/saved-media/{type}",
    "delete",
    {
      op: "clearSavedMediaByType",
      summary: "種別指定で保存メディア削除",
      tags: ["storage"],
      params: [acc, pathParam("type", "mediaType (image/video/audio/file)")],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/vyline/saved-media/{chatMid}/{messageId}/restore",
    "post",
    {
      op: "restoreSavedMedia",
      summary: "保存メディアをゴミ箱から復元",
      tags: ["storage"],
      params: [acc, chatMid, pathParam("messageId", "メッセージ ID")],
      responses: {
        "200": okRes(),
        "404": { description: "復元対象が見つからない" },
      },
    },
  ],
];
