/**
 * chats/persist.ts — fetchChatsInner フェーズ J: 取得結果の保存と VylineCache への反映。
 */

import { vylinePutGroup, vylinePutProfile } from "../../../storage/vylineCache.js";
import { upsertChats } from "../../../storage/chatStore.js";
import type { StoredChat } from "../../../storage/chatStoreTypes.js";
import { pictureStatusToUrl } from "../contacts.js";

import type { Chat } from "@vyline/types";
import type { ChatsSources, GroupIndex, UserIndex } from "./types.js";

export async function persistFetchedChats(
  accountId: string,
  result: Chat[],
  messageBoxes: any[],
  users: ChatsSources["users"],
  userByMid: UserIndex,
  joinedChats: ChatsSources["joinedChats"],
  groupByMid: GroupIndex,
): Promise<void> {
  await upsertChats(
    accountId,
    result.map((c) => {
      const row: StoredChat = {
        mid: c.mid,
        name: c.name,
        kind: c.kind,
        hasMessages: c.hasMessages,
        updatedAt: new Date().toISOString(),
      };
      if (c.lastMessageTime) row.lastMessageTime = c.lastMessageTime;
      if (c.lastMessageId) row.lastMessageId = c.lastMessageId;
      if (c.lastMessagePreview) row.lastMessagePreview = c.lastMessagePreview;
      if (c.thumbnailUrl) row.thumbnailUrl = c.thumbnailUrl;
      if (c.unreadCount != null) row.unreadCount = c.unreadCount;
      if (c.isOfficial) row.isOfficial = true;
      return row;
    }),
    { boxOrder: messageBoxes.map((b: { id: string }) => String(b.id)) },
  );

  // VylineCache にも友達名・アイコンを載せる
  for (const user of users) {
    const mid = user.mid;
    if (!mid) continue;
    const u = userByMid.get(mid);
    if (u?.displayName) {
      void vylinePutProfile(accountId, {
        mid,
        displayName: u.displayName,
        thumbnailUrl: u.thumbnailUrl,
      });
    }
  }
  for (const chat of joinedChats) {
    const g = groupByMid.get(chat.mid);
    if (!g) continue;
    const ps = String(g.raw?.pictureStatus ?? g.raw?.picturePath ?? "");
    const thumb = pictureStatusToUrl(ps);
    const put: {
      chatMid: string;
      name: string;
      thumbnailUrl?: string;
      memberMids: string[];
      members: [];
    } = {
      chatMid: chat.mid,
      name: g.name || chat.mid,
      memberMids: [],
      members: [],
    };
    if (thumb) put.thumbnailUrl = thumb;
    void vylinePutGroup(accountId, put);
  }
}
