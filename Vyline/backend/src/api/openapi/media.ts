/** openapi/media.ts — media ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, chatMid, pathParam, ok, error, okRes, body } from "./helpers.js";

export const mediaRoutes: Array<[string, Method, OpSpec]> = [
  // ── media ───────────────────────────────────────────────
  [
    "/api/line/{accountId}/media/{chatMid}/{messageId}",
    "get",
    {
      op: "downloadMediaByE2EE",
      summary: "メディア取得（キャッシュ → OBS → RPC フォールバック）",
      description: "LINE OBS: downloadMediaByE2EE",
      tags: ["media"],
      params: [
        acc,
        chatMid,
        pathParam("messageId", "メッセージ ID"),
        { name: "preview", in: "query", schema: { type: "string", enum: ["0", "1"] } },
      ],
      responses: {
        "200": {
          description: "バイナリ",
          content: { "*/*": { schema: { type: "string", format: "binary" } } },
        },
        "401": { description: "未ログイン" },
        "422": { description: "取得不能（期限切れ等）" },
      },
    },
  ],
  [
    "/api/line/{accountId}/send-media",
    "post",
    {
      op: "sendMedia",
      summary: "単体メディア送信",
      description: "LINE OBS: uploadMediaByE2EE / uploadObjectForService",
      tags: ["media"],
      params: [acc],
      requestBody: body(["chatMid", "dataBase64"], {
        chatMid: { type: "string" },
        dataBase64: {
          type: "string",
          maxLength: 15000000,
          description: "base64文字列は最大15,000,000文字",
        },
        mimeType: { type: "string" },
        filename: { type: "string" },
        mediaType: { type: "string", enum: ["image", "video", "audio", "file", "gif"] },
      }),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/send-media-batch",
    "post",
    {
      op: "sendMediaBatch",
      summary: "複数メディアの一括送信",
      description:
        "各アイテムは個別の IMAGE メッセージとして送信される。" +
        "plain 経路では OBS /r/talk/m/reqseq 連番アップロードにより LINE サーバ側がメッセージを生成する。",
      tags: ["media"],
      params: [acc],
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: { $ref: "#/components/schemas/MediaBatchRequest" } },
        },
      },
      responses: {
        "200": {
          description: "送信完了",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  ok: { type: "boolean" },
                  count: { type: "integer", description: "送信できたアイテム数" },
                },
              },
            },
          },
        },
        "400": {
          description: "chatMid/items 不備",
          content: { "application/json": { schema: error } },
        },
        "413": { description: "ファイル超過", content: { "application/json": { schema: error } } },
      },
    },
  ],
];
