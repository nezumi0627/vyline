/** openapi/announcements.ts — announcements ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, chatMid, pathParam, jsonRes, okRes, body } from "./helpers.js";

export const announcementsRoutes: Array<[string, Method, OpSpec]> = [
  // ── announcements ───────────────────────────────────────
  [
    "/api/line/{accountId}/getChatRoomAnnouncements/{chatMid}",
    "get",
    {
      op: "getChatRoomAnnouncements",
      summary: "アナウンス一覧取得",
      description: "LINE: getChatRoomAnnouncements",
      tags: ["announcements"],
      params: [acc, chatMid],
      responses: { "200": jsonRes("アナウンス配列") },
    },
  ],
  [
    "/api/line/{accountId}/createChatRoomAnnouncement",
    "post",
    {
      op: "createChatRoomAnnouncement",
      summary: "アナウンス作成",
      description: "LINE: createChatRoomAnnouncement",
      tags: ["announcements"],
      params: [acc],
      requestBody: body(["chatMid", "text"], {
        chatMid: { type: "string" },
        text: { type: "string" },
        messageId: { type: "string" },
      }),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/removeChatRoomAnnouncement/{chatMid}/{seq}",
    "delete",
    {
      op: "removeChatRoomAnnouncement",
      summary: "アナウンス削除",
      description: "LINE: removeChatRoomAnnouncement",
      tags: ["announcements"],
      params: [acc, chatMid, pathParam("seq", "アナウンス連番")],
      responses: { "200": okRes() },
    },
  ],
];
