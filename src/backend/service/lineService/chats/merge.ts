/**
 * chats/merge.ts — fetchChatsInner フェーズ K: 復元済みチャットとのマージ（ディスク順を正本にする）。
 */

import { getCacheMeta, getStoredChats } from "../../../storage/chatStore.js";
import { log } from "../runtime.js";

import type { Chat } from "@vyline/types";
import type { ChatsSources } from "./types.js";
import { reconcileChatUnreadWithLocalRead } from "./helpers.js";

export async function mergeWithStoredChats(
  accountId: string,
  result: Chat[],
  storedChats: Chat[],
  messageBoxes: any[],
  users: ChatsSources["users"],
  joinedChats: ChatsSources["joinedChats"],
): Promise<Chat[]> {
  // 通常RPCに現れない復元済みチャットも一覧から消さない。
  // upsertChats は復元名・種別・最新履歴を保持するため、ここでディスク順を正本にして
  // live-only の left / official / profile 情報だけ重ねる。
  const liveByMid = new Map(result.map((chat) => [chat.mid, chat]));
  // 並びと新しい行は保存後から取る。比べる相手は、いまの保存で上書きされる前の行。
  // （#596: 初回ログイン直後の一覧表示 + 保存済み最新メッセージの保持）
  const storedChatsByMid = new Map(storedChats.map((chat) => [chat.mid, chat]));
  const mergedResult = (await getStoredChats(accountId)).map((saved) => {
    const stored = storedChatsByMid.get(saved.mid) ?? saved;
    const live = liveByMid.get(stored.mid);
    if (!live) return stored;
    const storedTime = stored.lastMessageTime ?? 0;
    const liveTime = live.lastMessageTime ?? 0;
    const useStoredLast = storedTime > liveTime;
    const liveNameIsFallback = !live.name || live.name === live.mid || live.name === "(No Name)";
    return {
      ...stored,
      ...live,
      name: liveNameIsFallback && stored.name ? stored.name : live.name,
      kind: live.kind === "unknown" ? stored.kind : live.kind,
      hasMessages: stored.hasMessages || live.hasMessages,
      lastMessageTime: Math.max(storedTime, liveTime),
      ...(useStoredLast && stored.lastMessageId
        ? { lastMessageId: stored.lastMessageId }
        : live.lastMessageId
          ? { lastMessageId: live.lastMessageId }
          : stored.lastMessageId
            ? { lastMessageId: stored.lastMessageId }
            : {}),
      ...(useStoredLast && stored.lastMessagePreview
        ? { lastMessagePreview: stored.lastMessagePreview }
        : live.lastMessagePreview
          ? { lastMessagePreview: live.lastMessagePreview }
          : stored.lastMessagePreview
            ? { lastMessagePreview: stored.lastMessagePreview }
            : {}),
      ...(stored.restoredHistory || live.restoredHistory ? { restoredHistory: true } : {}),
    };
  });
  // 取得中に既読が確定したケースも返却直前の保存済み位置で反映する。
  const latestReadMeta = await getCacheMeta(accountId);
  for (let index = 0; index < mergedResult.length; index++) {
    const chat = mergedResult[index]!;
    mergedResult[index] = reconcileChatUnreadWithLocalRead(
      chat,
      latestReadMeta.localReadUpTo?.[chat.mid]?.messageId,
    );
  }

  log.debug(
    {
      accountId,
      count: mergedResult.length,
      activeBoxes: messageBoxes.length,
      friends: users.length,
      groups: joinedChats.length,
      restoredOnly: mergedResult.filter((chat) => !liveByMid.has(chat.mid)).length,
    },
    "chats fetched (desktop messageBox order + restored history)",
  );
  return mergedResult;
}
