/**
 * api/line/square.ts — api.line の Square。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import { captureBackendFetch, request } from "../http.js";

export const lineSquare = {
  squareStatus: (accountId: string) =>
    request<{ ok: boolean; enabled: boolean }>(
      "GET",
      `/line/${encodeURIComponent(accountId)}/square/status`,
    ),

  squareEnable: (accountId: string) =>
    request<{ ok: boolean; enabled: boolean }>(
      "POST",
      `/line/${encodeURIComponent(accountId)}/square/enable`,
      { enabled: true },
    ),

  squareDisable: (accountId: string) =>
    request<{ ok: boolean; enabled: boolean }>(
      "POST",
      `/line/${encodeURIComponent(accountId)}/square/disable`,
    ),

  squareOverview: (accountId: string) =>
    request<{
      ok: boolean;
      stale?: boolean;
      squares: Array<{ mid: string; name: string; profileImageObsHash?: string; desc?: string }>;
      rooms: Array<{ id: string; name?: string; parentSquareId?: string | null }>;
    }>("GET", `/line/${encodeURIComponent(accountId)}/square/overview`),

  squareCreate: (accountId: string, name: string, description: string) =>
    request<{
      ok: boolean;
      square: { mid: string; name: string };
      room: { id: string; name: string; parentSquareId: string };
    }>("POST", `/line/${encodeURIComponent(accountId)}/square/create`, { name, description }),

  squareAnnouncements: (accountId: string, roomId: string) =>
    request<{
      ok: boolean;
      announcements: Array<{
        announcementSeq: string | number;
        type: number;
        contents: unknown;
        createdAt: string | number;
        creator: string;
      }>;
    }>(
      "GET",
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/announcements`,
    ),

  squareCreateAnnouncement: (accountId: string, roomId: string, messageId: string) =>
    request<{ ok: boolean }>(
      "POST",
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/announcements`,
      { messageId },
    ),

  squareDeleteAnnouncement: (accountId: string, roomId: string, sequence: string | number) =>
    request<{ ok: boolean }>(
      "DELETE",
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/announcements/${encodeURIComponent(String(sequence))}`,
    ),

  squareInvitation: (accountId: string, roomId: string) =>
    request<{ ok: boolean; invitationURL: string }>(
      "GET",
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/invitation`,
    ),

  squareSearch: (accountId: string, query: string) =>
    request<{
      ok: boolean;
      error?: string;
      retryAfterMs?: number;
      squares?: Array<{
        mid: string;
        name: string;
        desc?: string;
        invitationURL?: string;
        profileImageObsHash?: string;
      }>;
    }>(
      "GET",
      `/line/${encodeURIComponent(accountId)}/square/search?q=${encodeURIComponent(query)}`,
    ),

  squareMessages: (accountId: string, roomId: string, limit = 50, threadMid?: string) =>
    request<{
      ok: boolean;
      stale?: boolean;
      roomId: string;
      mySquareMemberMid?: string | null;
      messages: Array<{
        message?: {
          id: string;
          text?: string;
          createdTime?: number | string;
          from?: string;
          contentType?: number | string;
        };
        threadInfo?: { chatThreadMid?: string; threadRoot?: boolean };
      }>;
      continuationToken: string | null;
      threadMid: string | null;
    }>(
      "GET",
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/messages?limit=${limit}${threadMid ? `&threadMid=${encodeURIComponent(threadMid)}` : ""}`,
    ),

  squareThreadSendMessage: (
    accountId: string,
    roomId: string,
    threadMid: string,
    operationId: string,
    text: string,
  ) =>
    request<{ ok: boolean; error?: string; retryAfterMs?: number }>(
      "POST",
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/threads/${encodeURIComponent(threadMid)}/messages`,
      { operationId, text },
    ),

  squareThreadContext: (accountId: string, roomId: string, threadMid: string) =>
    request<{
      ok: boolean;
      state: number | string;
      membershipState: number | string | null;
      rootMessage?: unknown;
    }>(
      "GET",
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/threads/${encodeURIComponent(threadMid)}`,
    ),

  squareThreadJoin: (accountId: string, roomId: string, threadMid: string) =>
    request<{ ok: boolean }>(
      "POST",
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/threads/${encodeURIComponent(threadMid)}/join`,
    ),

  squareMembers: (accountId: string, roomId: string, cursor?: string, limit = 100) =>
    request<{
      ok: boolean;
      members: Array<{
        squareMemberMid: string;
        displayName: string;
        profileImageObsHash?: string;
        role: string | number;
      }>;
      continuationToken: string | null;
    }>(
      "GET",
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/members?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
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
    request<{ ok: boolean; error?: string; retryAfterMs?: number }>(
      "POST",
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/messages`,
      { operationId, text },
    ),

  squareSendSticker: (
    accountId: string,
    roomId: string,
    operationId: string,
    packageId: string,
    stickerId: string,
    isPremium = false,
  ) =>
    request<{ ok: boolean; error?: string; retryAfterMs?: number }>(
      "POST",
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/stickers`,
      { operationId, packageId, stickerId, isPremium },
    ),

  squareMarkRead: (accountId: string, roomId: string, messageId: string, threadMid?: string) =>
    request<{ ok: boolean }>(
      "POST",
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}/read`,
      threadMid ? { threadMid } : {},
    ),

  squareReact: (
    accountId: string,
    roomId: string,
    messageId: string,
    reaction: "NICE" | "LOVE" | "FUN" | "AMAZING" | "SAD" | "OMG",
    threadMid?: string,
  ) =>
    request<{ ok: boolean }>(
      "POST",
      `/line/${encodeURIComponent(accountId)}/square/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}/reactions`,
      { reaction, ...(threadMid ? { threadMid } : {}) },
    ),
};
