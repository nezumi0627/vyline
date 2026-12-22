/**
 * api/line/manage.ts — api.line の チャット・連絡先管理・ブロック・リアクション。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import { authHeaders, BASE, request, uploadBinary } from "../http.js";
import type {
  ProfileResponse,
  UnsendResponse,
  EditResponse,
  EditNoticeResponse,
  Message,
} from "@vyline/types";

export const lineManage = {
  commonGroups: (accountId: string, targetMid: string, excludeChatId?: string) =>
    request<{
      ok: boolean;
      groups?: Array<{
        chatMid: string;
        name: string;
        thumbnailUrl?: string;
        memberMids: string[];
      }>;
      error?: string;
    }>(
      "GET",
      `/line/${encodeURIComponent(accountId)}/getCommonGroupIds/${encodeURIComponent(targetMid)}${
        excludeChatId ? `?exclude=${encodeURIComponent(excludeChatId)}` : ""
      }`,
    ),

  createGroup: (
    accountId: string,
    name: string,
    memberMids: string[],
    mode: "group" | "room" = "group",
  ) =>
    request<{
      ok: boolean;
      chat?: { chatMid: string; name: string };
      error?: string;
      code?: string;
      createGroupBanned?: boolean;
    }>("POST", `/line/${encodeURIComponent(accountId)}/createChat`, { name, memberMids, mode }),

  updateChatPicture: (
    accountId: string,
    chatMid: string,
    bytes: ArrayBuffer,
    mime = "image/jpeg",
  ) =>
    uploadBinary<{ ok: boolean; error?: string }>(
      `/line/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatMid)}/picture`,
      new Blob([bytes], { type: mime }),
      { "Content-Type": mime },
    ),

  deleteFriend: (accountId: string, mid: string) =>
    request<{ ok: boolean; error?: string }>(
      "DELETE",
      `/line/${encodeURIComponent(accountId)}/contacts/${encodeURIComponent(mid)}`,
    ),

  updateChatName: (accountId: string, chatMid: string, name: string) =>
    request<{ ok: boolean; error?: string }>(
      "PATCH",
      `/line/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatMid)}`,
      { name },
    ),

  updateGroupNotifications: (accountId: string, chatMid: string, disabled: boolean) =>
    request<{ ok: boolean; error?: string }>(
      "PATCH",
      `/line/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatMid)}/settings`,
      { notificationDisabled: disabled },
    ),

  updateGroupInviteTicket: (accountId: string, chatMid: string, prevented: boolean) =>
    request<{ ok: boolean; error?: string }>(
      "PATCH",
      `/line/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatMid)}/settings`,
      { preventedJoinByTicket: prevented },
    ),

  unsendMessage: (accountId: string, messageId: string) =>
    request<UnsendResponse>("POST", `/line/${accountId}/unsendMessage`, { messageId }),

  restoreRevokedMessage: (accountId: string, chatMid: string, messageId: string) =>
    request<{ ok: boolean; error?: string; text?: string | null; contentType?: string }>(
      "POST",
      `/line/${accountId}/restore?chatMid=${encodeURIComponent(chatMid)}`,
      { messageId },
    ),

  deleteRevokedMessage: (accountId: string, chatMid: string, messageId: string) =>
    request<{ ok: boolean; error?: string }>(
      "DELETE",
      `/line/${encodeURIComponent(accountId)}/messages/${encodeURIComponent(chatMid)}/${encodeURIComponent(messageId)}`,
    ),

  editMessage: (accountId: string, chatMid: string, messageId: string, text: string) =>
    request<EditResponse>("POST", `/line/${accountId}/edit`, { chatMid, messageId, text }),

  getEditNotice: (accountId: string, chatMid: string) =>
    request<EditNoticeResponse>("GET", `/line/${accountId}/getEditNotice/${chatMid}`),

  getMessageHistory: (accountId: string, chatMid: string, messageId: string) =>
    request<{ ok: true; history: Message["history"] }>(
      "GET",
      `/line/${accountId}/getMessageHistory/${encodeURIComponent(chatMid)}/${encodeURIComponent(messageId)}`,
    ),

  /** 相手ユーザーのプロフィール取得 (アイコン URL 用) */
  getContact: (accountId: string, targetMid: string) =>
    request<ProfileResponse>("GET", `/line/${accountId}/getContact/${targetMid}`),

  contactProfile: (accountId: string, targetMid: string) =>
    request<ProfileResponse>(
      "GET",
      `/line/${accountId}/getContact/${encodeURIComponent(targetMid)}`,
    ),

  chatMembers: (accountId: string, chatMid: string) =>
    request<{
      ok: boolean;
      members?: Array<{ mid: string; displayName: string; thumbnailUrl?: string }>;
    }>("GET", `/line/${accountId}/getChatMembers/${encodeURIComponent(chatMid)}`),

  addFriendByMid: (accountId: string, mid: string) =>
    request<{ ok: boolean; error?: string }>(
      "POST",
      `/line/${encodeURIComponent(accountId)}/contacts/${encodeURIComponent(mid)}/add`,
      {},
    ),

  /** Vyline プロフィール/グループキャッシュ */
  getVylineCache: (accountId: string) =>
    request<{
      ok: boolean;
      profiles?: Record<
        string,
        {
          mid: string;
          displayName: string;
          thumbnailUrl?: string;
          statusMessage?: string;
          musicProfile?: string;
          birthday?: string;
          backgroundUrl?: string;
          updatedAt: number;
        }
      >;
      groups?: Record<string, unknown>;
      error?: string;
    }>("GET", `/line/${accountId}/vyline/cache`),

  getVylineStorageInfo: () =>
    request<{
      ok: boolean;
      driveLetter?: string;
      disk?: { totalBytes: number; freeBytes: number; usedBytes: number };
      vylineTotal: number;
      cacheSize: number;
      savedMediaSize: number;
      cache: {
        cdn: number;
        icons: number;
      };
      savedMedia: {
        image: number;
        video: number;
        audio: number;
        file: number;
      };
      error?: string;
    }>("GET", "/line/vyline/storage"),

  clearCache: (accountId: string) =>
    request<{ ok: boolean; removed?: number; error?: string }>(
      "DELETE",
      `/line/${accountId}/vyline/cache`,
    ),

  clearCdnCache: () =>
    request<{ ok: boolean; removed?: number; error?: string }>("DELETE", "/line/vyline/cache/cdn"),

  clearIconCache: () =>
    request<{ ok: boolean; removed?: number; error?: string }>(
      "DELETE",
      "/line/vyline/cache/icons",
    ),

  clearSavedMedia: (accountId: string) =>
    request<{ ok: boolean; removed?: number; error?: string }>(
      "DELETE",
      `/line/${accountId}/vyline/saved-media`,
    ),

  clearSavedMediaByType: (accountId: string, type: string) =>
    request<{ ok: boolean; removed?: number; type?: string; error?: string }>(
      "DELETE",
      `/line/${accountId}/vyline/saved-media/${type}`,
    ),

  warmCache: (accountId: string, mids: string[]) =>
    request<{ ok: boolean; profiles?: Record<string, unknown>; count?: number; error?: string }>(
      "POST",
      `/line/${accountId}/vyline/warm`,
      { mids },
    ),

  getChatMembers: (accountId: string, chatMid: string) =>
    request<{
      ok: boolean;
      chatMid?: string;
      name?: string;
      thumbnailUrl?: string;
      members?: Array<{
        mid: string;
        displayName: string;
        thumbnailUrl?: string;
        statusMessage?: string;
      }>;
      fromCache?: boolean;
      error?: string;
    }>("GET", `/line/${accountId}/getChatMembers/${encodeURIComponent(chatMid)}`),

  updateProfileAttributes: (
    accountId: string,
    body: {
      displayName?: string;
      statusMessage?: string;
      phoneticName?: string;
      musicProfile?: string;
    },
  ) => request<ProfileResponse>("PATCH", `/line/${accountId}/updateProfileAttributes`, body),

  updateProfileImage: (accountId: string, bytes: ArrayBuffer, mime = "image/jpeg") =>
    fetch(`${BASE}/line/${encodeURIComponent(accountId)}/profile/image`, {
      method: "POST",
      headers: { "Content-Type": mime, ...authHeaders() },
      body: bytes,
    }).then(async (res) => {
      const text = await res.text();
      return JSON.parse(text || "{}") as ProfileResponse & { objId?: string };
    }),

  updateProfileBackground: (accountId: string, bytes: ArrayBuffer, mime = "image/jpeg") =>
    fetch(`${BASE}/line/${encodeURIComponent(accountId)}/profile/background`, {
      method: "POST",
      headers: { "Content-Type": mime, ...authHeaders() },
      body: bytes,
    }).then(async (res) => {
      const text = await res.text();
      return JSON.parse(text || "{}") as {
        ok: boolean;
        objId?: string;
        backgroundUrl?: string;
        error?: string;
      };
    }),

  updateContactSetting: (accountId: string, mid: string, displayNameOverride: string | null) =>
    request<{ ok: boolean; error?: string }>(
      "PATCH",
      `/line/${accountId}/updateContactSetting/${encodeURIComponent(mid)}`,
      { displayNameOverride },
    ),

  leaveChat: (accountId: string, chatMid: string) =>
    request<{ ok: boolean; error?: string; alreadyLeft?: boolean }>(
      "POST",
      `/line/${accountId}/chats/${encodeURIComponent(chatMid)}/leave`,
    ),

  getChatLocks: (accountId: string) =>
    request<{ ok: boolean; chatMids?: string[]; error?: string }>(
      "GET",
      `/line/${accountId}/chat-locks`,
    ),

  setChatLocked: (accountId: string, chatMid: string, locked: boolean) =>
    request<{ ok: boolean; locked?: boolean; chatMids?: string[]; error?: string }>(
      "PUT",
      `/line/${accountId}/chat-locks/${encodeURIComponent(chatMid)}`,
      { locked },
    ),

  blockContact: (accountId: string, mid: string, sqliteDiffSync = false) =>
    request<{ ok: boolean; error?: string }>(
      "POST",
      `/line/${accountId}/blockContact/${encodeURIComponent(mid)}${sqliteDiffSync ? "?sqliteDiffSync=1" : ""}`,
    ),

  unblockContact: (accountId: string, mid: string, sqliteDiffSync = false) =>
    request<{ ok: boolean; error?: string }>(
      "DELETE",
      `/line/${accountId}/unblockContact/${encodeURIComponent(mid)}${sqliteDiffSync ? "?sqliteDiffSync=1" : ""}`,
    ),

  getBlockedContactIds: (accountId: string) =>
    request<{ ok: boolean; mids?: string[]; error?: string }>(
      "GET",
      `/line/${accountId}/getBlockedContactIds`,
    ),

  blockedContacts: (accountId: string, sqliteDiffSync = false) =>
    request<{ ok: boolean; mids?: string[]; error?: string }>(
      "GET",
      `/line/${accountId}/getBlockedContactIds${sqliteDiffSync ? "?sqliteDiffSync=1" : ""}`,
    ),

  verifyFriendBlockStatus: (accountId: string, mid?: string) =>
    request<{
      ok: boolean;
      results?: Array<{
        mid: string;
        status: "blocked" | "not_blocked" | "skipped" | "unknown";
        reason: string;
        official: boolean;
      }>;
      error?: string;
    }>("POST", `/line/${accountId}/block-verification`, mid ? { mid } : {}),

  createChat: (accountId: string, name: string, memberMids: string[]) =>
    request<{
      ok: boolean;
      chat?: { chatMid: string; name: string };
      error?: string;
      code?: string;
      createGroupBanned?: boolean;
    }>("POST", `/line/${accountId}/createChat`, { name, memberMids }),

  getFeatureLocks: (accountId: string) =>
    request<{
      ok: boolean;
      locks?: {
        createGroupBanned: boolean;
        createGroupBannedAt: string | null;
        createGroupBannedReason: string | null;
      };
    }>("GET", `/line/${accountId}/feature-locks`),

  releaseCreateGroupBan: (accountId: string) =>
    request<{
      ok: boolean;
      locks?: {
        createGroupBanned: boolean;
        createGroupBannedAt: string | null;
        createGroupBannedReason: string | null;
      };
    }>("DELETE", `/line/${accountId}/feature-locks/create-group-ban`),

  inviteIntoChat: (accountId: string, chatMid: string, memberMids: string[]) =>
    request<{ ok: boolean; error?: string }>(
      "POST",
      `/line/${accountId}/inviteIntoChat/${encodeURIComponent(chatMid)}`,
      { memberMids },
    ),

  getProxySettings: (accountId: string) =>
    request<{ ok: boolean; proxy?: { enabled: boolean; url: string } }>(
      "GET",
      `/line/${accountId}/proxy`,
    ),

  setProxySettings: (accountId: string, enabled: boolean, url: string) =>
    request<{ ok: boolean; proxy?: { enabled: boolean; url: string }; error?: string }>(
      "PUT",
      `/line/${accountId}/proxy`,
      { enabled, url },
    ),

  reactToMessage: (
    accountId: string,
    messageId: string,
    reaction: "NICE" | "LOVE" | "FUN" | "AMAZING" | "SAD" | "OMG" | "UNDO",
  ) =>
    request<{ ok: boolean; error?: string }>(
      "POST",
      `/line/${accountId}/messages/${encodeURIComponent(messageId)}/react`,
      { reaction },
    ),

  react: (
    accountId: string,
    messageId: string,
    reaction: "NICE" | "LOVE" | "FUN" | "AMAZING" | "SAD" | "OMG" | "UNDO",
  ) => lineManage.reactToMessage(accountId, messageId, reaction),

  reindexMessages: (accountId: string) =>
    request<{ ok: boolean; chats?: number; messages?: number; error?: string }>(
      "POST",
      `/line/${accountId}/index`,
    ),

  setNotificationsEnabled: (accountId: string, enable: boolean) =>
    request<{ ok: boolean; masterEnable?: boolean; error?: string }>(
      "POST",
      `/line/${accountId}/setNotificationsEnabled`,
      { enable },
    ),
};
