/**
 * api/line/manage.ts — api.line の チャット・連絡先管理・ブロック・リアクション。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import type { InferResponseType } from "hono/client";
import { authHeaders, BASE, encodeParams, request, rpc, rpcJson, uploadBinary } from "../http.js";
import type { bootstrapRouter } from "../../../../backend/api/line/bootstrap.js";
import type { manageRouter } from "../../../../backend/api/line/manage.js";
import type { profileRouter } from "../../../../backend/api/line/profile.js";

const line = rpc<typeof manageRouter>("/line")[":accountId"];
const contacts = rpc<typeof bootstrapRouter>("/line")[":accountId"];
const profile = rpc<typeof profileRouter>("/line")[":accountId"];

/** 画像をそのまま送る。応答の型だけルーターから受け取る。 */
const postProfileImage = async <T>(
  accountId: string,
  kind: "image" | "background",
  bytes: ArrayBuffer,
  mime: string,
): Promise<T> => {
  const res = await fetch(`${BASE}/line/${encodeURIComponent(accountId)}/profile/${kind}`, {
    method: "POST",
    headers: { "Content-Type": mime, ...authHeaders() },
    body: bytes,
  });
  return JSON.parse((await res.text()) || "{}") as T;
};

export const lineManage = {
  commonGroups: (accountId: string, targetMid: string, excludeChatId?: string) =>
    rpcJson(
      profile.getCommonGroupIds[":targetMid"].$get({
        param: encodeParams({ accountId, targetMid }),
        query: { exclude: excludeChatId || undefined },
      }),
    ),

  createGroup: (
    accountId: string,
    name: string,
    memberMids: string[],
    mode: "group" | "room" = "group",
  ) =>
    rpcJson(
      line.createChat.$post({
        param: encodeParams({ accountId }),
        json: { name, memberMids, mode },
      }),
    ),

  updateChatPicture: (
    accountId: string,
    chatMid: string,
    bytes: ArrayBuffer,
    mime = "image/jpeg",
  ) =>
    uploadBinary<InferResponseType<(typeof line.chats)[":chatMid"]["picture"]["$post"]>>(
      `/line/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatMid)}/picture`,
      new Blob([bytes], { type: mime }),
      { "Content-Type": mime },
    ),

  deleteFriend: (accountId: string, mid: string) =>
    rpcJson(line.contacts[":mid"].$delete({ param: encodeParams({ accountId, mid }) })),

  updateChatName: (accountId: string, chatMid: string, name: string) =>
    rpcJson(
      line.chats[":chatMid"].$patch({
        param: encodeParams({ accountId, chatMid }),
        json: { name },
      }),
    ),

  updateGroupNotifications: (accountId: string, chatMid: string, disabled: boolean) =>
    rpcJson(
      line.chats[":chatMid"].settings.$patch({
        param: encodeParams({ accountId, chatMid }),
        json: { notificationDisabled: disabled },
      }),
    ),

  updateGroupInviteTicket: (accountId: string, chatMid: string, prevented: boolean) =>
    rpcJson(
      line.chats[":chatMid"].settings.$patch({
        param: encodeParams({ accountId, chatMid }),
        json: { preventedJoinByTicket: prevented },
      }),
    ),

  /** 相手ユーザーのプロフィール取得 (アイコン URL 用) */
  getContact: (accountId: string, targetMid: string) =>
    rpcJson(
      contacts.getContact[":targetMid"].$get({ param: encodeParams({ accountId, targetMid }) }),
    ),

  contactProfile: (accountId: string, targetMid: string) =>
    lineManage.getContact(accountId, targetMid),

  chatMembers: (accountId: string, chatMid: string) =>
    lineManage.getChatMembers(accountId, chatMid),

  addFriendByMid: (accountId: string, mid: string) =>
    rpcJson(
      contacts.contacts[":mid"].add.$post({ param: encodeParams({ accountId, mid }), json: {} }),
    ),

  /** Vyline プロフィール/グループキャッシュ */
  getVylineCache: (accountId: string) =>
    rpcJson(profile.vyline.cache.$get({ param: encodeParams({ accountId }) })),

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
    rpcJson(profile.vyline.cache.$delete({ param: encodeParams({ accountId }) })),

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
    rpcJson(profile.vyline.warm.$post({ param: encodeParams({ accountId }), json: { mids } })),

  getChatMembers: (accountId: string, chatMid: string) =>
    rpcJson(
      profile.getChatMembers[":chatMid"].$get({ param: encodeParams({ accountId, chatMid }) }),
    ),

  updateProfileAttributes: (
    accountId: string,
    json: {
      displayName?: string;
      statusMessage?: string;
      phoneticName?: string;
      musicProfile?: string;
    },
  ) =>
    rpcJson(profile.updateProfileAttributes.$patch({ param: encodeParams({ accountId }), json })),

  updateProfileImage: (accountId: string, bytes: ArrayBuffer, mime = "image/jpeg") =>
    postProfileImage<InferResponseType<typeof profile.profile.image.$post>>(
      accountId,
      "image",
      bytes,
      mime,
    ),

  updateProfileBackground: (accountId: string, bytes: ArrayBuffer, mime = "image/jpeg") =>
    postProfileImage<InferResponseType<typeof profile.profile.background.$post>>(
      accountId,
      "background",
      bytes,
      mime,
    ),

  updateContactSetting: (accountId: string, mid: string, displayNameOverride: string | null) =>
    rpcJson(
      line.updateContactSetting[":mid"].$patch({
        param: encodeParams({ accountId, mid }),
        json: { displayNameOverride },
      }),
    ),

  leaveChat: (accountId: string, chatMid: string) =>
    rpcJson(line.chats[":chatMid"].leave.$post({ param: encodeParams({ accountId, chatMid }) })),

  getChatLocks: (accountId: string) =>
    rpcJson(contacts["chat-locks"].$get({ param: encodeParams({ accountId }) })),

  setChatLocked: (accountId: string, chatMid: string, locked: boolean) =>
    rpcJson(
      contacts["chat-locks"][":chatMid"].$put({
        param: encodeParams({ accountId, chatMid }),
        json: { locked },
      }),
    ),

  blockContact: (accountId: string, mid: string, sqliteDiffSync = false) =>
    rpcJson(
      line.blockContact[":mid"].$post({
        param: encodeParams({ accountId, mid }),
        query: { sqliteDiffSync: sqliteDiffSync ? "1" : undefined },
      }),
    ),

  unblockContact: (accountId: string, mid: string, sqliteDiffSync = false) =>
    rpcJson(
      line.unblockContact[":mid"].$delete({
        param: encodeParams({ accountId, mid }),
        query: { sqliteDiffSync: sqliteDiffSync ? "1" : undefined },
      }),
    ),

  getBlockedContactIds: (accountId: string) => lineManage.blockedContacts(accountId),

  blockedContacts: (accountId: string, sqliteDiffSync = false) =>
    rpcJson(
      line.getBlockedContactIds.$get({
        param: encodeParams({ accountId }),
        query: { sqliteDiffSync: sqliteDiffSync ? "1" : undefined },
      }),
    ),

  verifyFriendBlockStatus: (accountId: string, mid?: string) =>
    rpcJson(
      line["block-verification"].$post({
        param: encodeParams({ accountId }),
        json: mid ? { mid } : {},
      }),
    ),

  createChat: (accountId: string, name: string, memberMids: string[]) =>
    rpcJson(
      line.createChat.$post({ param: encodeParams({ accountId }), json: { name, memberMids } }),
    ),

  getFeatureLocks: (accountId: string) =>
    rpcJson(line["feature-locks"].$get({ param: encodeParams({ accountId }) })),

  releaseCreateGroupBan: (accountId: string) =>
    rpcJson(
      line["feature-locks"]["create-group-ban"].$delete({ param: encodeParams({ accountId }) }),
    ),

  inviteIntoChat: (accountId: string, chatMid: string, memberMids: string[]) =>
    rpcJson(
      line.inviteIntoChat[":chatMid"].$post({
        param: encodeParams({ accountId, chatMid }),
        json: { memberMids },
      }),
    ),

  getProxySettings: (accountId: string) =>
    rpcJson(line.proxy.$get({ param: encodeParams({ accountId }) })),

  setProxySettings: (accountId: string, enabled: boolean, url: string) =>
    rpcJson(line.proxy.$put({ param: encodeParams({ accountId }), json: { enabled, url } })),

  reactToMessage: (
    accountId: string,
    messageId: string,
    reaction: "NICE" | "LOVE" | "FUN" | "AMAZING" | "SAD" | "OMG" | "UNDO",
  ) =>
    rpcJson(
      line.messages[":messageId"].react.$post({
        param: encodeParams({ accountId, messageId }),
        json: { reaction },
      }),
    ),

  react: (
    accountId: string,
    messageId: string,
    reaction: "NICE" | "LOVE" | "FUN" | "AMAZING" | "SAD" | "OMG" | "UNDO",
  ) => lineManage.reactToMessage(accountId, messageId, reaction),

  // hc は末尾の /index を URL から落とすので、パスは手で書く。
  reindexMessages: (accountId: string) =>
    request<InferResponseType<typeof line.index.$post>>(
      "POST",
      `/line/${encodeURIComponent(accountId)}/index`,
    ),

  setNotificationsEnabled: (accountId: string, enable: boolean) =>
    rpcJson(
      line.setNotificationsEnabled.$post({ param: encodeParams({ accountId }), json: { enable } }),
    ),
};
