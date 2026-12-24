/**
 * api/openapi.line.ts — BFF (/api/line) 内部 API の OpenAPI 3.1 仕様
 *
 * 通話 WebSocket だけは例外で、Hono の外で素の /line/{accountId}/call/ws を受ける。
 *
 * Swagger UI は GET /docs および /swagger で提供される。
 * 公開 REST API (/v1) の仕様は openapi.yaml を参照（/openapi/v1.yaml で提供）。
 *
 * operationId は可能な限り LINE プロトコルの関数名（RPC_DICTIONARY の
 * canonicalName、linejs 相当）を尊重する。LINE に対応 RPC が無いものは
 * Vyline 拡張として camelCase で定義する。
 */

import type { Method, OpSpec } from "./openapi/helpers.js";
import { jsonRes } from "./openapi/helpers.js";
import { sessionRoutes } from "./openapi/session.js";
import { chatsRoutes } from "./openapi/chats.js";
import { messagesRoutes } from "./openapi/messages.js";
import { mediaRoutes } from "./openapi/media.js";
import { stickersRoutes } from "./openapi/stickers.js";
import { contactsRoutes } from "./openapi/contacts.js";
import { notesRoutes } from "./openapi/notes.js";
import { albumsRoutes } from "./openapi/albums.js";
import { pollsRoutes } from "./openapi/polls.js";
import { scheduleRoutes } from "./openapi/schedule.js";
import { announcementsRoutes } from "./openapi/announcements.js";
import { callsRoutes } from "./openapi/calls.js";
import { backupRoutes } from "./openapi/backup.js";
import { miscRoutes } from "./openapi/misc.js";

// ── 操作テーブル ────────────────────────────────────────────
// [routePath, method, tag, spec]
// operationId は LINE 関数名準拠（Vyline 拡張は description に明記）
// 各タグのルートは api/openapi/ 配下のモジュールに分割されており、
// ここでは元の登録順のまま連結する。
const routes: Array<[string, Method, OpSpec]> = [
  ...sessionRoutes,
  ...chatsRoutes,
  ...messagesRoutes,
  ...mediaRoutes,
  ...stickersRoutes,
  ...contactsRoutes,
  ...notesRoutes,
  ...albumsRoutes,
  ...pollsRoutes,
  ...scheduleRoutes,
  ...announcementsRoutes,
  ...callsRoutes,
  ...backupRoutes,
  ...miscRoutes,
];

function buildPaths() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [route, method, spec] of routes) {
    const item = (paths[route] ??= {});
    item[method] = {
      tags: spec.tags,
      operationId: spec.op,
      summary: spec.summary,
      ...(spec.description ? { description: spec.description } : {}),
      ...(spec.params?.length ? { parameters: spec.params } : {}),
      ...(spec.requestBody ? { requestBody: spec.requestBody } : {}),
      ...(spec.responses ?? { "200": jsonRes("結果") }),
    };
  }
  return paths;
}

export const lineOpenApiSpec = {
  openapi: "3.1.0",
  info: {
    title: "Vyline BFF API",
    version: "0.6.0",
    license: { name: "MIT" },
    description:
      "Vyline フロントエンドが利用する内部 BFF API。セッション Cookie / ローカル実行を前提とし、" +
      "外部公開は想定していない。安定した公開 API は /v1 (openapi.yaml) を使用すること。\n\n" +
      "operationId は LINE プロトコルの関数名（sendMessage / unsendMessage / sendChatChecked など、" +
      "RPC_DICTIONARY canonicalName 準拠）を尊重している。",
  },
  servers: [{ url: "{baseUrl}", variables: { baseUrl: { default: "http://127.0.0.1:3001" } } }],
  security: [],
  tags: [
    { name: "session", description: "セッション・プロフィール・ヘルスチェック" },
    { name: "chats", description: "チャット一覧・グループ管理・起動時 hydrate" },
    { name: "messages", description: "メッセージ取得・送信・既読・編集・リアクション" },
    { name: "media", description: "メディア送受信（複数一括含む）" },
    { name: "stickers", description: "スタンプ・絵文字・コンビネーションスタンプ" },
    { name: "contacts", description: "連絡先・ブロック" },
    { name: "notes", description: "ノート" },
    { name: "albums", description: "アルバム" },
    { name: "polls", description: "アンケート" },
    { name: "schedule", description: "予定" },
    { name: "announcements", description: "アナウンス" },
    { name: "calls", description: "通話" },
    { name: "backup", description: "VylineBackup の作成・復元" },
    { name: "credentials", description: "認証情報の安全な引き継ぎ・再発行" },
    { name: "storage", description: "キャッシュ・ストレージ管理" },
    { name: "misc", description: "その他（プロキシ・復元など Vyline 拡張）" },
  ],
  paths: buildPaths(),
  components: {
    schemas: {
      MediaBatchItem: {
        type: "object",
        required: ["dataBase64"],
        properties: {
          dataBase64: {
            type: "string",
            maxLength: 15000000,
            description: "base64 エンコードされたバイナリ（最大15,000,000文字）",
          },
          mimeType: { type: "string", example: "image/png" },
          filename: { type: "string" },
          mediaType: { type: "string", enum: ["image", "video", "audio", "file", "gif"] },
        },
      },
      MediaBatchRequest: {
        type: "object",
        required: ["chatMid", "items"],
        properties: {
          chatMid: { type: "string" },
          items: {
            type: "array",
            minItems: 1,
            maxItems: 32,
            items: { $ref: "#/components/schemas/MediaBatchItem" },
          },
        },
      },
      Message: {
        type: "object",
        properties: {
          id: { type: "string" },
          from: { type: "string" },
          to: { type: "string" },
          text: { type: ["string", "null"] },
          contentType: { type: "string" },
          createdTime: { type: "integer", format: "int64" },
          isMyMessage: { type: "boolean" },
          relatedMessageId: { type: ["string", "null"] },
          messageRelationType: { type: ["string", "null"] },
          relatedMessageServiceCode: { type: ["string", "null"] },
          contentMetadata: { type: ["object", "null"] },
          readCount: { type: ["integer", "null"] },
        },
      },
    },
  },
} as const;
