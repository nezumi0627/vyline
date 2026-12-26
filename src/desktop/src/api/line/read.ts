/** api/line/read.ts — api.line の 既読・同期。 */

import type { bootstrapRouter } from "../../../../backend/api/line/bootstrap.js";
import type { readRouter } from "../../../../backend/api/line/read.js";
import { encodeParams, rpc, rpcJson } from "../http.js";

const read = rpc<typeof readRouter>("/line")[":accountId"];
const messages = rpc<typeof bootstrapRouter>("/line")[":accountId"];

export const lineRead = {
  /** 既読にする */
  markAsRead: (accountId: string, chatMid: string, lastMessageId?: string) =>
    lineRead.sendChatChecked(accountId, chatMid, lastMessageId),
  sendChatChecked: (accountId: string, chatMid: string, lastMessageId?: string) =>
    rpcJson(
      read.sendChatChecked.$post({
        param: encodeParams({ accountId }),
        json: { chatMid, lastMessageId },
      }),
    ),

  markAllAsRead: (accountId: string, chatMids?: string[]) =>
    rpcJson(read["read-all"].$post({ param: encodeParams({ accountId }), json: { chatMids } })),

  markReadBatch: (accountId: string, targets: Array<{ chatMid: string; lastMessageId: string }>) =>
    rpcJson(read["read-batch"].$post({ param: encodeParams({ accountId }), json: { targets } })),

  /** 自分の送信メッセージの既読状態（軽量） */
  getMessageReadRange: (
    accountId: string,
    chatMid: string,
    messageIds: string[],
    opts?: { force?: boolean },
  ) =>
    rpcJson(
      read.getMessageReadRange[":chatMid"].$get({
        param: encodeParams({ accountId, chatMid }),
        query: { ids: messageIds.join(","), force: opts?.force ? "1" : undefined },
      }),
    ),

  /** Talk Push バッファから新着取得 */
  fetchOperations: (accountId: string, cursor = 0) =>
    rpcJson(
      messages.fetchOperations.$get({
        param: encodeParams({ accountId }),
        query: { cursor: String(cursor) },
      }),
    ),

  /** after より新しいメッセージ（fallback） */
  getMessageDelta: (accountId: string, chatMid: string, afterMessageId: string, limit = 25) =>
    rpcJson(
      messages.getMessageDelta[":chatMid"].$get({
        param: encodeParams({ accountId, chatMid }),
        query: { after: afterMessageId, limit: String(limit) },
      }),
    ),
};
