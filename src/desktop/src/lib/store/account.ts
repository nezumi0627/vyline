/**
 * アカウント・セッション・画面クローム（screen/notice/block/lock 等） のスライス。
 */

import type { State, StoreGet, StoreSet } from "./state.js";
import { api } from "../../api/client.js";
import { revokeMessageObjectUrls, revokeObjectUrl } from "./messageUtils.js";
import {
  clearAccountRuntimeState,
  noticeTimer,
  resetRestoredChatPrefs,
  sessionOpenedChats,
} from "./runtime.js";
import { PRODUCT_VERSION } from "../productVersion.js";

export function createAccountSlice(
  set: StoreSet,
  get: StoreGet,
): Pick<
  State,
  | "setScreen"
  | "setAccountId"
  | "resetAccountData"
  | "toggleChatReadDisabled"
  | "syncBlockedMids"
  | "setBlockedMids"
  | "isBlockedMid"
  | "syncChatLocks"
  | "setChatLocked"
  | "dismissUpdateNote"
  | "openManualWhatsNew"
  | "closeManualWhatsNew"
  | "setProfileDrawer"
  | "setIndexing"
  | "showNotice"
> {
  return {
    setScreen: (s) => {
      set({ screen: s });
    },

    setAccountId: (id) => {
      const currentAccountId = get().accountId;
      const accountChanged = id !== currentAccountId;
      if (accountChanged) {
        resetRestoredChatPrefs(
          currentAccountId === null
            ? get().chats.map((c) => [c.id, { pinned: c.pinned, localName: c.localName }])
            : [],
        );
      }
      if (accountChanged) {
        clearAccountRuntimeState();
      }
      if (accountChanged) {
        revokeMessageObjectUrls(get().messages);
        revokeObjectUrl(get().self.avatarUrl);
        revokeObjectUrl(get().self.backgroundUrl);
        // アカウント切替時に前アカウントの会話・既読・一時 UI を残さない。
        // 共有 MID をまたぐ表示漏れを防ぎ、後続 hydrate の正本を明確にする。
        set({
          accountId: id,
          activeChatId: null,
          chats: [],
          messages: [],
          loadingChats: false,
          loadingMessages: false,
          initialChatScrollMessageId: null,
          initialChatScrollUnreadCount: 0,
          initialChatScrollPending: false,
          initialChatScrollMode: null,
          memberProfile: null,
          profileDrawerOpen: false,
          replyToId: null,
          highlightMessageId: null,
          customOrder: [],
          notice: null,
          e2eeSelfKeyMismatch: null,
          e2eeSelfKeyDialogOpen: false,
          e2eeSelfKeyUnverified: null,
          readWatermarks: {},
          announcements: {},
          readDisabledMids: {},
          blockedMids: [],
          lockedChatMids: [],
        });
      } else {
        set({ accountId: id });
      }
      if (id) void get().syncChatLocks();
      // #541 の自己鍵イベントはログイン時に発火するため、push だけでは
      // 拾えない。アカウント有効化時に現在状態を取得して反映する。
      if (id) void get().syncE2EESelfKeyStatus();
    },

    resetAccountData: () =>
      set((st) => {
        revokeMessageObjectUrls(st.messages);
        revokeObjectUrl(st.self.avatarUrl);
        revokeObjectUrl(st.self.backgroundUrl);
        clearAccountRuntimeState();
        return {
          chats: [],
          messages: [],
          activeChatId: null,
          loadingChats: false,
          loadingMessages: false,
          profileDrawerOpen: false,
          memberProfile: null,
          notice: null,
          e2eeSelfKeyMismatch: null,
          e2eeSelfKeyDialogOpen: false,
          e2eeSelfKeyUnverified: null,
          announcements: {},
          drafts: {},
          draftSticons: {},
          draftMentions: {},
          replyToId: null,
          highlightMessageId: null,
          initialChatScrollMessageId: null,
          initialChatScrollUnreadCount: 0,
          initialChatScrollPending: false,
          initialChatScrollMode: null,
          customOrder: [],
          readDisabledMids: {},
          blockedMids: [],
          lockedChatMids: [],
          readWatermarks: {},
        };
      }),

    toggleChatReadDisabled: (id) => {
      set((st) => {
        const next = { ...st.readDisabledMids };
        if (next[id]) delete next[id];
        else next[id] = true;
        return { readDisabledMids: next };
      });
      const st = get();
      if (
        !st.readDisabledMids[id] &&
        st.settings.readReceipts &&
        st.activeChatId === id &&
        sessionOpenedChats.has(id)
      ) {
        void st.markChatRead(id);
      }
    },

    syncBlockedMids: async () => {
      const { accountId, demoMode } = get();
      if (demoMode) return;
      if (!accountId) return;
      try {
        const res = await api.line.getBlockedContactIds(accountId);
        if (get().accountId !== accountId) return;
        if (res.ok && Array.isArray(res.mids)) set({ blockedMids: res.mids });
      } catch {
        /* silent */
      }
    },

    setBlockedMids: (mids) => set({ blockedMids: mids }),

    isBlockedMid: (mid) => get().blockedMids.includes(mid),

    syncChatLocks: async () => {
      const { accountId, demoMode } = get();
      if (!accountId || demoMode) return;
      try {
        const res = await api.line.getChatLocks(accountId);
        if (res.ok && Array.isArray(res.chatMids) && get().accountId === accountId) {
          set({ lockedChatMids: res.chatMids });
        }
      } catch {
        /* silent */
      }
    },

    setChatLocked: async (chatMid, locked) => {
      const { accountId, demoMode } = get();
      if (demoMode) {
        set((st) => ({
          lockedChatMids: locked
            ? st.lockedChatMids.includes(chatMid)
              ? st.lockedChatMids
              : [...st.lockedChatMids, chatMid]
            : st.lockedChatMids.filter((id) => id !== chatMid),
        }));
        return true;
      }
      if (!accountId) return false;
      const res = await api.line.setChatLocked(accountId, chatMid, locked);
      if (!res.ok) return false;
      if (get().accountId === accountId) set({ lockedChatMids: res.chatMids ?? [] });
      return true;
    },

    dismissUpdateNote: () =>
      set({
        showUpdateNote: false,
        seenUpdateVersion: PRODUCT_VERSION,
        screen: "chat",
      }),

    openManualWhatsNew: () => set({ showManualWhatsNew: true }),

    closeManualWhatsNew: (openChat = false) =>
      set({ showManualWhatsNew: false, ...(openChat ? { screen: "chat" as const } : {}) }),

    setProfileDrawer: (open) => set({ profileDrawerOpen: open }),

    setIndexing: (v) => set({ indexing: v }),

    showNotice: (msg, ms = 4_000) => {
      set({ notice: msg });
      const prev = noticeTimer.current;
      if (prev) clearTimeout(prev);
      noticeTimer.current = setTimeout(() => set({ notice: null }), ms);
    },
  };
}
