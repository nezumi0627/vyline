/**
 * api/line/square.ts — api.line の Square。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import type { InferRequestType } from "hono/client";
import { captureBackendFetch, encodeParams, rpc, rpcJson, rpcOk } from "../http.js";
import type { squareRouter } from "../../../../backend/api/line/square.js";

const square = rpc<typeof squareRouter>("/line")[":accountId"].square;
const room = square.rooms[":roomId"];
const thread = room.threads[":threadMid"];
const message = room.messages[":messageId"];

type Reaction = InferRequestType<typeof message.reactions.$post>["json"]["reaction"];

export const lineSquare = {
  squareStatus: (accountId: string) =>
    rpcOk(square.status.$get({ param: encodeParams({ accountId }) })),

  squareEnable: (accountId: string) =>
    rpcOk(square.enable.$post({ param: encodeParams({ accountId }), json: { enabled: true } })),

  squareDisable: (accountId: string) =>
    rpcOk(square.disable.$post({ param: encodeParams({ accountId }) })),

  squareOverview: (accountId: string) =>
    rpcJson(square.overview.$get({ param: encodeParams({ accountId }) })),

  squareCreate: (accountId: string, name: string, description: string) =>
    rpcJson(
      square.create.$post({ param: encodeParams({ accountId }), json: { name, description } }),
    ),

  squareAnnouncements: (accountId: string, roomId: string) =>
    rpcJson(room.announcements.$get({ param: encodeParams({ accountId, roomId }) })),

  squareCreateAnnouncement: (accountId: string, roomId: string, messageId: string) =>
    rpcJson(
      room.announcements.$post({ param: encodeParams({ accountId, roomId }), json: { messageId } }),
    ),

  squareDeleteAnnouncement: (accountId: string, roomId: string, sequence: string | number) =>
    rpcJson(
      room.announcements[":announcementSeq"].$delete({
        param: encodeParams({ accountId, roomId, announcementSeq: String(sequence) }),
      }),
    ),

  squareInvitation: (accountId: string, roomId: string) =>
    rpcJson(room.invitation.$get({ param: encodeParams({ accountId, roomId }) })),

  squareSearch: (accountId: string, q: string) =>
    rpcJson(square.search.$get({ param: encodeParams({ accountId }), query: { q } })),

  squareMessages: (accountId: string, roomId: string, limit = 50, threadMid?: string) =>
    rpcJson(
      room.messages.$get({
        param: encodeParams({ accountId, roomId }),
        query: { limit: String(limit), threadMid: threadMid || undefined },
      }),
    ),

  squareThreadSendMessage: (
    accountId: string,
    roomId: string,
    threadMid: string,
    operationId: string,
    text: string,
  ) =>
    rpcJson(
      thread.messages.$post({
        param: encodeParams({ accountId, roomId, threadMid }),
        json: { operationId, text },
      }),
    ),

  squareThreadContext: (accountId: string, roomId: string, threadMid: string) =>
    rpcJson(thread.$get({ param: encodeParams({ accountId, roomId, threadMid }) })),

  squareThreadJoin: (accountId: string, roomId: string, threadMid: string) =>
    rpcJson(thread.join.$post({ param: encodeParams({ accountId, roomId, threadMid }) })),

  squareMembers: (accountId: string, roomId: string, cursor?: string, limit = 100) =>
    rpcJson(
      room.members.$get({
        param: encodeParams({ accountId, roomId }),
        query: { limit: String(limit), cursor: cursor || undefined },
      }),
    ),

  squareMediaPreview: async (accountId: string, roomId: string, messageId: string) => {
    const fetchBackend = captureBackendFetch();
    const response = await fetchBackend(
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}/media-preview`,
    );
    if (!response.ok) throw new Error("Square media preview unavailable");
    return response.blob();
  },

  squareSendMessage: (accountId: string, roomId: string, operationId: string, text: string) =>
    rpcJson(
      room.messages.$post({
        param: encodeParams({ accountId, roomId }),
        json: { operationId, text },
      }),
    ),

  squareSendSticker: (
    accountId: string,
    roomId: string,
    operationId: string,
    packageId: string,
    stickerId: string,
    isPremium = false,
  ) =>
    rpcJson(
      room.stickers.$post({
        param: encodeParams({ accountId, roomId }),
        json: { operationId, packageId, stickerId, isPremium },
      }),
    ),

  squareMarkRead: (accountId: string, roomId: string, messageId: string, threadMid?: string) =>
    rpcJson(
      message.read.$post({
        param: encodeParams({ accountId, roomId, messageId }),
        json: threadMid ? { threadMid } : {},
      }),
    ),

  squareReact: (
    accountId: string,
    roomId: string,
    messageId: string,
    reaction: Reaction,
    threadMid?: string,
  ) =>
    rpcJson(
      message.reactions.$post({
        param: encodeParams({ accountId, roomId, messageId }),
        json: { reaction, ...(threadMid ? { threadMid } : {}) },
      }),
    ),
};
