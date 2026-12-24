/**
 * api/line/read.ts — api.line の 既読・同期。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import { request } from "../http.js";
import type {
  MessagesDeltaResponse,
  EventsPollResponse,
  ReadReceiptsResponse,
} from "@vyline/types";

export const lineRead = {
  /** 既読にする */
  markAsRead: (accountId: string, chatMid: string, lastMessageId?: string) =>
    request<{ ok: boolean; error?: string; lastMessageId?: string }>(
      "POST",
      `/line/${accountId}/sendChatChecked`,
      {
        chatMid,
        lastMessageId,
      },
    ),
  sendChatChecked: (accountId: string, chatMid: string, lastMessageId?: string) =>
    request<{ ok: boolean; lastMessageId?: string }>("POST", `/line/${accountId}/sendChatChecked`, {
      chatMid,
      lastMessageId,
    }),

  markAllAsRead: (accountId: string, chatMids?: string[]) =>
    request<{ ok: boolean; count?: number }>("POST", `/line/${accountId}/read-all`, {
      chatMids,
    }),

  markReadBatch: (accountId: string, targets: Array<{ chatMid: string; lastMessageId: string }>) =>
    request<{ ok: boolean; count?: number }>("POST", `/line/${accountId}/read-batch`, {
      targets,
    }),

  /** 自分の送信メッセージの既読状態（軽量） */
  getMessageReadRange: (
    accountId: string,
    chatMid: string,
    messageIds: string[],
    opts?: { force?: boolean },
  ) =>
    request<ReadReceiptsResponse>(
      "GET",
      `/line/${accountId}/getMessageReadRange/${encodeURIComponent(chatMid)}?ids=${messageIds.map(encodeURIComponent).join(",")}${opts?.force ? "&force=1" : ""}`,
    ),

  /** Talk Push バッファから新着取得 */
  fetchOperations: (accountId: string, cursor = 0) =>
    request<EventsPollResponse>(
      "GET",
      `/line/${accountId}/fetchOperations?cursor=${encodeURIComponent(String(cursor))}`,
    ),

  /** after より新しいメッセージ（fallback） */
  getMessageDelta: (accountId: string, chatMid: string, afterMessageId: string, limit = 25) =>
    request<MessagesDeltaResponse>(
      "GET",
      `/line/${accountId}/getMessageDelta/${encodeURIComponent(chatMid)}?after=${encodeURIComponent(afterMessageId)}&limit=${limit}`,
    ),
};
