/**
 * chats/previews.ts — fetchChatsInner フェーズ G: 復号済みプレビューの保持。
 */

import {
  getStoredChats,
  shouldPreserveResolvedLastMessagePreview,
} from "../../../storage/chatStore.js";

import type { Chat } from "@vyline/types";

export async function preserveStoredPreviews(accountId: string, result: Chat[]): Promise<void> {
  // Keep a previously decrypted preview when the latest box response only
  // contains an encrypted placeholder for the same message.
  const storedPreviewChats = await getStoredChats(accountId);
  const storedByMid = new Map(storedPreviewChats.map((chat) => [chat.mid, chat]));
  for (const chat of result) {
    const stored = storedByMid.get(chat.mid);
    const preview = stored?.lastMessagePreview;
    if (stored && preview && shouldPreserveResolvedLastMessagePreview(stored, chat)) {
      chat.lastMessagePreview = preview;
    }
  }
}
