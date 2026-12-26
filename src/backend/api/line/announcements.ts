/**
 * api/line/announcements.ts — BFF (/api/line) ルート: チャットルームアナウンス
 *
 * api/line.ts が lineRouter にまとめる。
 */

import { Hono } from "hono";
import {
  getChatRoomAnnouncements,
  createChatRoomAnnouncement,
  removeChatRoomAnnouncement,
} from "../../service/lineService.js";
import { jsonBody } from "../jsonBody.js";
import { handleError } from "./shared.js";

// 画面から送る値の型
type NewAnnouncement = { chatMid: string; text: string; messageId?: string };

export const announcementsRouter = new Hono()
  // ─── チャットルーム アナウンス（ピン留め） ─────────────────
  .get("/:accountId/getChatRoomAnnouncements/:chatMid", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    try {
      return c.json({ ok: true, data: await getChatRoomAnnouncements(accountId, chatMid) });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/createChatRoomAnnouncement", jsonBody<NewAnnouncement>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{ chatMid: string; text: string; messageId?: string }>();
    if (!body.chatMid || !body.text?.trim()) {
      return c.json({ ok: false, error: "chatMid と text が必要です" }, 400);
    }
    try {
      return c.json({
        ok: true,
        data: await createChatRoomAnnouncement(
          accountId,
          body.chatMid,
          body.text.trim(),
          body.messageId,
        ),
      });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/:accountId/removeChatRoomAnnouncement/:chatMid/:seq", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    const seq = c.req.param("seq");
    try {
      await removeChatRoomAnnouncement(accountId, chatMid, seq);
      return c.json({ ok: true });
    } catch (err) {
      return handleError(err, c);
    }
  });
