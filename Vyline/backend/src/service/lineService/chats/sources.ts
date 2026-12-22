/**
 * chats/sources.ts — fetchChatsInner フェーズ A: 6系統の取得（失敗時は空で継続）。
 */

import {
  getCacheMeta,
  getLatestIncomingMessageIds,
  getStoredChats,
} from "../../../storage/chatStore.js";
import { log } from "../runtime.js";
import { fetchMessageBoxesCached } from "../chatCache.js";

import type { ChatsSources, LineClient } from "./types.js";

export async function fetchChatsSources(
  accountId: string,
  client: LineClient,
): Promise<ChatsSources> {
  let joinedChatsFetchFailed = false;
  let messageBoxesFetchFailed = false;

  const [messageBoxes, joinedChats, users, storedChats, cacheMeta, storedIncomingIds] =
    await Promise.all([
      fetchMessageBoxesCached(accountId, client, { forChats: true }).catch((err) => {
        messageBoxesFetchFailed = true;
        log.warn({ accountId, err }, "message box fetch failed — preserving cached chats");
        return [] as any[];
      }),
      client.fetchJoinedChats().catch((err) => {
        joinedChatsFetchFailed = true;
        log.warn({ accountId, err }, "fetchJoinedChats failed — preserving cached groups");
        return [] as Awaited<ReturnType<typeof client.fetchJoinedChats>>;
      }),
      client.fetchUsers().catch((err) => {
        log.warn({ accountId, err }, "fetchUsers failed — skipping friends");
        return [] as Awaited<ReturnType<typeof client.fetchUsers>>;
      }),
      getStoredChats(accountId),
      getCacheMeta(accountId),
      getLatestIncomingMessageIds(accountId).catch((): Record<string, string> => ({})),
    ]);
  return {
    messageBoxes,
    joinedChats,
    users,
    storedChats,
    cacheMeta,
    storedIncomingIds,
    messageBoxesFetchFailed,
    joinedChatsFetchFailed,
  };
}
