/**
 * chats/membership.ts — fetchChatsInner フェーズ C: 空同期ガードと参加メンバーシップの同期。
 */

import { chatMembershipStorage } from "../chatCache.js";

import type { ChatsSources } from "./types.js";

export async function guardAndSyncMembership(
  accountId: string,
  sources: ChatsSources,
): Promise<Set<string>> {
  const { messageBoxes, joinedChats, users, storedChats } = sources;
  const { messageBoxesFetchFailed, joinedChatsFetchFailed } = sources;
  const joinedMids = new Set(joinedChats.map((chat) => chat.mid));
  if (
    !messageBoxesFetchFailed &&
    !joinedChatsFetchFailed &&
    !messageBoxes.length &&
    !joinedMids.size &&
    !users.length &&
    storedChats.length
  ) {
    throw new Error("empty chat sync; retaining cached roster");
  }
  if (!joinedChatsFetchFailed && !messageBoxesFetchFailed) {
    await chatMembershipStorage.mutate(accountId, (membership) => {
      for (const chat of storedChats) {
        if (chat.kind === "group" || chat.kind === "room")
          membership[chat.mid] = joinedMids.has(chat.mid);
      }
      for (const box of messageBoxes) {
        const mid = String(box.id);
        if (/^[cr]/.test(mid)) membership[mid] = joinedMids.has(mid);
      }
      for (const mid of joinedMids) membership[mid] = true;
    });
  }
  return joinedMids;
}
