/**
 * api/line/announcements.ts — BFF (/api/line) ルート: チャットルームアナウンス
 *
 * api/line.ts が lineRouter にまとめる。
 */

import {
  getChatRoomAnnouncements,
  createChatRoomAnnouncement,
  removeChatRoomAnnouncement,
} from "../../service/lineService.js";
import { handleError } from "./shared.js";
import {
  Account,
  AccountChat,
  createRoute,
  createRouter,
  errors,
  jsonBody,
  ok,
  optional,
  param,
  params,
  required,
  success,
  typed,
  z,
  type Result,
} from "../openapi.js";

export const announcementsRouter = createRouter()
  // ─── チャットルーム アナウンス（ピン留め） ─────────────────
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/getChatRoomAnnouncements/{chatMid}",
      operationId: "getChatRoomAnnouncements",
      summary: "アナウンス一覧取得",
      description: "LINE: getChatRoomAnnouncements",
      tags: ["announcements"],
      request: { params: AccountChat },
      responses: {
        200: ok("アナウンス配列", {
          data: z.array(typed<Result<typeof getChatRoomAnnouncements>[number]>()),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      try {
        return success(c, { data: await getChatRoomAnnouncements(accountId, chatMid) });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/createChatRoomAnnouncement",
      operationId: "createChatRoomAnnouncement",
      summary: "アナウンス作成",
      description: "LINE: createChatRoomAnnouncement",
      tags: ["announcements"],
      request: {
        params: Account,
        body: jsonBody({
          chatMid: required(),
          text: z.string({ error: "required" }).trim().min(1, "required"),
          messageId: optional(z.string()),
        }),
      },
      responses: {
        200: ok("結果", { data: typed<Result<typeof createChatRoomAnnouncement>>() }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        return success(c, {
          data: await createChatRoomAnnouncement(
            accountId,
            body.chatMid,
            body.text,
            body.messageId,
          ),
        });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/removeChatRoomAnnouncement/{chatMid}/{seq}",
      operationId: "removeChatRoomAnnouncement",
      summary: "アナウンス削除",
      description: "LINE: removeChatRoomAnnouncement",
      tags: ["announcements"],
      request: {
        params: Account.extend({ chatMid: params.chatMid, seq: param("アナウンス連番") }),
      },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      const seq = c.req.param("seq");
      try {
        await removeChatRoomAnnouncement(accountId, chatMid, seq);
        return success(c);
      } catch (err) {
        return handleError(err, c);
      }
    },
  );
