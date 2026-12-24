/** openapi/stickers.ts — stickers ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, chatMid, jsonRes, body } from "./helpers.js";

export const stickersRoutes: Array<[string, Method, OpSpec]> = [
  // ── stickers ────────────────────────────────────────────
  [
    "/api/line/{accountId}/stickers",
    "get",
    {
      op: "getOwnedStickers",
      summary: "所持スタンプ一覧",
      tags: ["stickers"],
      params: [acc],
      responses: { "200": jsonRes("スタンプパック配列") },
    },
  ],
  [
    "/api/line/{accountId}/send-sticker",
    "post",
    {
      op: "sendSticker",
      summary: "スタンプ送信",
      description: "LINE: sendMessage (contentType STICKER)",
      tags: ["stickers"],
      params: [acc],
      requestBody: body(["chatMid"], {
        chatMid: { type: "string" },
        packageId: { type: "string" },
        stickerId: { type: "string" },
      }),
      responses: { "200": jsonRes("結果") },
    },
  ],
  [
    "/api/line/{accountId}/send-emoji",
    "post",
    {
      op: "sendEmoji",
      summary: "LINE 絵文字送信",
      description: "LINE: sendMessage (contentType EMOJI / productIds)",
      tags: ["stickers"],
      params: [acc],
      requestBody: body(["chatMid"], {
        chatMid: { type: "string" },
        emoji: { type: "object", description: "productId / emojiId 等" },
        relatedMessageId: { type: "string" },
      }),
      responses: { "200": jsonRes("結果") },
    },
  ],
  [
    "/api/line/{accountId}/canCreateCombinationSticker",
    "post",
    {
      op: "canCreateCombinationSticker",
      summary: "コンビネーションスタンプ作成可否",
      tags: ["stickers"],
      params: [acc],
      responses: { "200": jsonRes("可否") },
    },
  ],
  [
    "/api/line/{accountId}/isStickerAvailableForCombinationSticker",
    "post",
    {
      op: "isStickerAvailableForCombinationSticker",
      summary: "利用可能スタンプ一覧",
      tags: ["stickers"],
      params: [acc],
      responses: { "200": jsonRes("スタンプ配列") },
    },
  ],
  [
    "/api/line/{accountId}/createCombinationSticker",
    "post",
    {
      op: "createCombinationSticker",
      summary: "コンビネーションスタンプ作成",
      tags: ["stickers"],
      params: [acc],
      requestBody: body(["items"], { items: { type: "array", items: { type: "object" } } }),
      responses: { "200": jsonRes("作成結果") },
    },
  ],
  [
    "/api/line/{accountId}/send-combination-sticker",
    "post",
    {
      op: "sendCombinationSticker",
      summary: "コンビネーションスタンプ送信",
      tags: ["stickers"],
      params: [acc],
      requestBody: body(["chatMid", "items"], {
        chatMid: { type: "string" },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              packageId: { type: "string" },
              stickerId: { type: "string" },
              x: { type: "number" },
              y: { type: "number" },
              size: { type: "number" },
            },
          },
        },
      }),
      responses: { "200": jsonRes("結果") },
    },
  ],
];
