/**
 * api/line/announce.ts — api.line の チャットルームアナウンス。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import type { InferResponseType } from "hono/client";
import { encodeParams, rpc, rpcJson } from "../http.js";
import type { announcementsRouter } from "../../../../backend/api/line/announcements.js";

const line = rpc<typeof announcementsRouter>("/line")[":accountId"];
const list = line.getChatRoomAnnouncements[":chatMid"];

export type Announcement = Extract<
  InferResponseType<typeof list.$get>,
  { ok: true }
>["data"][number];

export const lineAnnounce = {
  getChatRoomAnnouncements: (accountId: string, chatMid: string) =>
    rpcJson(list.$get({ param: encodeParams({ accountId, chatMid }) })),
  createChatRoomAnnouncement: (
    accountId: string,
    chatMid: string,
    text: string,
    messageId?: string,
  ) =>
    rpcJson(
      line.createChatRoomAnnouncement.$post({
        param: encodeParams({ accountId }),
        json: { chatMid, text, messageId },
      }),
    ),
  removeChatRoomAnnouncement: (accountId: string, chatMid: string, seq: string) =>
    rpcJson(
      line.removeChatRoomAnnouncement[":chatMid"][":seq"].$delete({
        param: encodeParams({ accountId, chatMid, seq }),
      }),
    ),
  create: (accountId: string, chatMid: string, text: string, messageId?: string) =>
    lineAnnounce.createChatRoomAnnouncement(accountId, chatMid, text, messageId),
  remove: (accountId: string, chatMid: string, seq: string) =>
    lineAnnounce.removeChatRoomAnnouncement(accountId, chatMid, seq),
};
