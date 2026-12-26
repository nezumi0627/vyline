/**
 * 設定・テーマ・下書き・並び順・サイドバー・アナウンス のスライス。
 */

import type { State, StoreGet, StoreSet } from "./state.js";
import { api, type Announcement } from "../../api/client.js";
import { setHiddenForAccount } from "../../hooks/useHiddenChats.js";
import { createDefaultSettings } from "./initialState.js";
import { enableWebPush } from "../pushClient.js";
import { shouldHidePushContent } from "../pushHide.js";
import { accountDraftKey, sessionOpenedChats } from "./runtime.js";
import { THEME_PRESETS } from "@vyline-dev/themes";

export function createPrefsSlice(
  set: StoreSet,
  get: StoreGet,
): Pick<
  State,
  | "loadAnnouncements"
  | "addAnnouncement"
  | "removeAnnouncement"
  | "resetSettings"
  | "setDraft"
  | "setDraftSticons"
  | "setDraftMentions"
  | "setReplyTo"
  | "scrollToMessage"
  | "togglePin"
  | "toggleHide"
  | "setHidden"
  | "toggleMute"
  | "setCustomOrder"
  | "reorderChat"
  | "moveChat"
  | "setSidebarWidth"
  | "toggleSidebar"
  | "setSidebarCollapsed"
  | "openMemberProfile"
  | "closeMemberProfile"
  | "setTheme"
  | "updateThemeField"
  | "updateSetting"
  | "setLocalName"
  | "updateSelf"
> {
  return {
    loadAnnouncements: async (chatId) => {
      const { accountId } = get();
      if (!accountId) return;
      try {
        const res = await api.line.announce.getChatRoomAnnouncements(accountId, chatId);
        if (get().accountId !== accountId) return;
        const list = (res as { ok: boolean; data: Announcement[] }).data ?? [];
        set((st) => ({ announcements: { ...st.announcements, [chatId]: list } }));
      } catch {
        // backend 未起動時等は静かに失敗
      }
    },

    addAnnouncement: (chatId, a) =>
      set((st) => ({
        announcements: {
          ...st.announcements,
          [chatId]: [a, ...(st.announcements[chatId] ?? [])],
        },
      })),

    removeAnnouncement: (chatId, seq) =>
      set((st) => ({
        announcements: {
          ...st.announcements,
          [chatId]: (st.announcements[chatId] ?? []).filter((x) => x.announcementSeq !== seq),
        },
      })),

    resetSettings: () =>
      set({
        theme: THEME_PRESETS[0]!,
        settings: createDefaultSettings(),
        sidebarWidth: 360,
        customOrder: [],
      }),

    setDraft: (chatId, text) =>
      set((st) => ({
        drafts: { ...st.drafts, [accountDraftKey(st.accountId, chatId)]: text },
      })),

    setDraftSticons: (chatId, sticons) =>
      set((st) => ({
        draftSticons: {
          ...st.draftSticons,
          [accountDraftKey(st.accountId, chatId)]: sticons,
        },
      })),

    setDraftMentions: (chatId, mentions) =>
      set((st) => ({
        draftMentions: {
          ...st.draftMentions,
          [accountDraftKey(st.accountId, chatId)]: mentions,
        },
      })),

    setReplyTo: (messageId) => set({ replyToId: messageId }),

    scrollToMessage: (messageId) => {
      // chat-area が highlightMessageId を監視して仮想リスト内をスクロールする
      set({ highlightMessageId: messageId });
    },

    togglePin: (id) =>
      set((st) => ({
        chats: st.chats.map((c) => (c.id === id ? { ...c, pinned: !c.pinned } : c)),
      })),

    toggleHide: (id) =>
      set((st) => {
        const nextHidden = !st.chats.find((c) => c.id === id)?.hidden;
        if (st.accountId) setHiddenForAccount(st.accountId, id, nextHidden);
        return {
          chats: st.chats.map((c) => (c.id === id ? { ...c, hidden: nextHidden } : c)),
        };
      }),

    setHidden: (id, hidden) =>
      set((st) => {
        if (st.accountId) setHiddenForAccount(st.accountId, id, hidden);
        return {
          chats: st.chats.map((c) => (c.id === id ? { ...c, hidden } : c)),
        };
      }),

    toggleMute: (id) => {
      set((st) => ({
        chats: st.chats.map((c) => (c.id === id ? { ...c, muted: !c.muted } : c)),
      }));
      // Push 側のミュート除外リストも追随させる。
      const st = get();
      if (
        st.accountId &&
        st.settings.webNotificationsEnabled &&
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
      ) {
        void enableWebPush(st.accountId, {
          hideContent: shouldHidePushContent(st.settings),
          mutedChatIds: st.chats.filter((c) => c.muted).map((c) => c.id),
        });
      }
    },

    setCustomOrder: (ids) => set({ customOrder: ids }),

    reorderChat: (dragId, targetId) =>
      set((st) => {
        if (st.settings.chatSort !== "custom" || dragId === targetId) return {};
        const order = st.customOrder.length ? [...st.customOrder] : st.chats.map((c) => c.id);
        const from = order.indexOf(dragId);
        const to = order.indexOf(targetId);
        if (from < 0 || to < 0) return {};
        order.splice(from, 1);
        order.splice(to, 0, dragId);
        return { customOrder: order };
      }),

    moveChat: (id, dir) =>
      set((st) => {
        const order = st.customOrder.length ? [...st.customOrder] : st.chats.map((c) => c.id);
        const i = order.indexOf(id);
        const j = i + dir;
        if (i < 0 || j < 0 || j >= order.length) return {};
        [order[i], order[j]] = [order[j]!, order[i]!];
        return { customOrder: order };
      }),

    setSidebarWidth: (w) => set({ sidebarWidth: Math.max(260, Math.min(520, w)) }),

    toggleSidebar: () => set((st) => ({ sidebarCollapsed: !st.sidebarCollapsed })),

    setSidebarCollapsed: (v) => set({ sidebarCollapsed: v }),

    openMemberProfile: (chatId, memberId) => set({ memberProfile: { chatId, memberId } }),

    closeMemberProfile: () => set({ memberProfile: null }),

    setTheme: (t) => set({ theme: { ...t } }),

    updateThemeField: (field, value) =>
      set((st) => ({
        theme: { ...st.theme, [field]: value, id: "custom", name: "カスタム" },
      })),

    updateSetting: (k, v) => {
      set((st) => ({ settings: { ...st.settings, [k]: v } }));
      if (k === "aiEnabled") {
        try {
          localStorage.setItem("vyline:ai-enabled-v1", v ? "1" : "0");
        } catch {
          /* app remains disabled only for this session */
        }
      }
      if (k === "readReceipts" && v === true) {
        const st = get();
        if (st.activeChatId && sessionOpenedChats.has(st.activeChatId)) {
          void st.markChatRead(st.activeChatId);
        }
      }
    },

    setLocalName: (chatId, name) =>
      set((st) => ({
        chats: st.chats.map((c) => (c.id === chatId ? { ...c, localName: name || undefined } : c)),
      })),

    updateSelf: (patch) => set((st) => ({ self: { ...st.self, ...patch } })),
  };
}
