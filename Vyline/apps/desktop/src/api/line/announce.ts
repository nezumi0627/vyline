/**
 * api/line/announce.ts — api.line の チャットルームアナウンス。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import { request } from "../http.js";

export interface Announcement {
  announcementSeq: string;
  text: string;
  link: string;
  creatorMid: string;
  createdTime: number;
}

export const lineAnnounce = {
  getChatRoomAnnouncements: (accountId: string, chatMid: string) =>
    request<{ ok: boolean; data: Announcement[] }>(
      "GET",
      `/line/${accountId}/getChatRoomAnnouncements/${encodeURIComponent(chatMid)}`,
    ),
  createChatRoomAnnouncement: (
    accountId: string,
    chatMid: string,
    text: string,
    messageId?: string,
  ) =>
    request<{ ok: boolean; data: { announcementSeq: string } }>(
      "POST",
      `/line/${accountId}/createChatRoomAnnouncement`,
      { chatMid, text, messageId },
    ),
  removeChatRoomAnnouncement: (accountId: string, chatMid: string, seq: string) =>
    request<{ ok: boolean; data: unknown }>(
      "DELETE",
      `/line/${accountId}/removeChatRoomAnnouncement/${encodeURIComponent(chatMid)}/${seq}`,
    ),
  create: (accountId: string, chatMid: string, text: string, messageId?: string) =>
    lineAnnounce.createChatRoomAnnouncement(accountId, chatMid, text, messageId),
  remove: (accountId: string, chatMid: string, seq: string) =>
    lineAnnounce.removeChatRoomAnnouncement(accountId, chatMid, seq),
};
