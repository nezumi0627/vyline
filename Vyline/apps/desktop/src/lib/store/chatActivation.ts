/**
 * チャットの open/close と初期スクロール位置の確定 のスライス。
 */

import type { State, StoreGet, StoreSet } from "./state.js";
import { api } from "../../api/client.js";
import { retainMessagesForChat } from "../chatMessageSelector.js";
import { resolveInitialUnreadScrollTarget } from "../readReceiptSelection.js";
import { sessionOpenedChats } from "./runtime.js";

export function createChatActivationSlice(
  set: StoreSet,
  get: StoreGet,
): Pick<State, "openChat" | "_activateChat" | "closeChat" | "openDirectChatWith"> {
  return {
    openChat: (id) => {
      sessionOpenedChats.add(id);
      get()._activateChat(id, { history: true });
    },

    _activateChat: (id, opts) => {
      const opts2 = opts ?? {};
      const current = get();
      const chatMessages = retainMessagesForChat(current.messages, id);
      const unreadCount = current.chats.find((chat) => chat.id === id)?.unread ?? 0;
      const unreadTarget = resolveInitialUnreadScrollTarget(chatMessages, id, null, unreadCount);
      set((st) => ({
        screen: "chat",
        activeChatId: id,
        messages: chatMessages,
        initialChatScrollMessageId: unreadTarget,
        initialChatScrollUnreadCount: unreadCount,
        initialChatScrollPending: Boolean(id),
        initialChatScrollMode: unreadTarget || unreadCount > 0 ? "unread" : "bottom",
        profileDrawerOpen: false,
        chats: st.chats.map((c) => (c.id === id ? { ...c, unread: 0 } : c)),
      }));
      const { accountId, settings, chats, demoMode, readDisabledMids } = get();
      if (
        !demoMode &&
        accountId &&
        settings.readReceipts &&
        !readDisabledMids[id] &&
        chatMessages.length > 0
      ) {
        void get().markChatRead(id);
      }
      if (accountId) {
        void api.line.getContact(accountId, id).catch(() => undefined);
        const chat = chats.find((c) => c.id === id);
        const mids =
          chat?.type === "group" ? (chat.members?.slice(0, 6).map((m) => m.id) ?? []) : [];
        for (const mid of mids) {
          void api.line.getContact(accountId, mid).catch(() => undefined);
        }
        void get().loadAnnouncements(id);
      }
      if (opts2.history && typeof window !== "undefined" && window.history) {
        const current = window.history.state as { chatId?: string } | null;
        if ((current?.chatId ?? null) !== id) {
          window.history.pushState({ chatId: id }, "");
        }
      }
    },

    closeChat: () =>
      set({
        activeChatId: null,
        messages: [],
        initialChatScrollMessageId: null,
        initialChatScrollUnreadCount: 0,
        initialChatScrollPending: false,
        initialChatScrollMode: null,
        profileDrawerOpen: false,
      }),

    openDirectChatWith: (memberMid) => {
      if (!memberMid.startsWith("u")) return;
      sessionOpenedChats.add(memberMid);
      const chatMessages = retainMessagesForChat(get().messages, memberMid);
      const unreadCount = get().chats.find((chat) => chat.id === memberMid)?.unread ?? 0;
      const unreadTarget = resolveInitialUnreadScrollTarget(
        chatMessages,
        memberMid,
        null,
        unreadCount,
      );
      set({
        memberProfile: null,
        profileDrawerOpen: false,
        screen: "chat",
        activeChatId: memberMid,
        messages: chatMessages,
        initialChatScrollMessageId: unreadTarget,
        initialChatScrollUnreadCount: unreadCount,
        initialChatScrollPending: true,
        initialChatScrollMode: unreadTarget || unreadCount > 0 ? "unread" : "bottom",
      });
      const { accountId, settings, readDisabledMids, demoMode } = get();
      if (
        !demoMode &&
        accountId &&
        settings.readReceipts &&
        !readDisabledMids[memberMid] &&
        chatMessages.length > 0
      ) {
        void get().markChatRead(memberMid);
      }
    },
  };
}
