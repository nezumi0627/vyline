/**
 * チャット表示・ソートなどの純粋ユーティリティ（store 非依存）。
 */

import type { Chat, ChatSort, Message, VyTheme } from "../store-types.js";

/** 起動時にチャットを自動選択せず、明示的な有効選択だけを維持する。 */
export function resolveChatToOpen(
  _accountId: string | null,
  activeChatId: string | null,
  availableChatIds: readonly string[],
): string | null {
  return activeChatId && availableChatIds.includes(activeChatId) ? activeChatId : null;
}

/** 指定メンバーと共通のグループ（members が読み込まれているもの） */
export function commonGroupsWith(chats: Chat[], memberId: string, excludeChatId?: string): Chat[] {
  return chats.filter(
    (c) =>
      c.type === "group" && c.id !== excludeChatId && c.members?.some((m) => m.id === memberId),
  );
}

export function sortChats(
  list: Chat[],
  sort: ChatSort,
  messages: Message[],
  customOrder: string[],
): Chat[] {
  const lastMessageTimes = new Map<string, number>();
  if (sort === "unread") {
    for (const message of messages) lastMessageTimes.set(message.chatId, message.createdAt);
  }
  const lastTs = (id: string, chat?: Chat) => {
    const fromMsg = lastMessageTimes.get(id) ?? 0;
    const fromApi = chat?.lastMessageTime ?? 0;
    return Math.max(fromMsg, fromApi);
  };
  const arr = [...list];
  if (sort === "custom") {
    const orderById = new Map(customOrder.map((id, index) => [id, index]));
    arr.sort((a, b) => {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      const rawA = orderById.get(a.id) ?? -1;
      const rawB = orderById.get(b.id) ?? -1;
      return (rawA < 0 ? 999 : rawA) - (rawB < 0 ? 999 : rawB);
    });
  } else if (sort === "unread") {
    arr.sort((a, b) => {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      if (b.unread !== a.unread) return b.unread - a.unread;
      return lastTs(b.id, b) - lastTs(a.id, a);
    });
  } else {
    // Desktop 準拠: API 返却順（getMessageBoxes）を維持。時刻再ソートしない
    arr.sort((a, b) => {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      return 0;
    });
  }
  return arr;
}

export const CHAT_SORT_LABELS: Record<ChatSort, string> = {
  recent: "最新順",
  unread: "未読順",
  custom: "カスタム順",
};

export function serializeTheme(t: VyTheme): string {
  return JSON.stringify({ ...t, id: "custom", name: t.name || "カスタム" });
}

export function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`;
}
