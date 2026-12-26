/**
 * 設定・テーマ・下書き・並び順・サイドバー・アナウンス のスライス。
 */

import type { State, StoreGet, StoreSet } from "./state.js";
import { api } from "../../api/client.js";
import { createDefaultSettings } from "./initialState.js";
import { enableWebPush } from "../pushClient.js";
import { shouldHidePushContent } from "../pushHide.js";
import { pickServerSettings, splitTheme } from "../preferences.js";
import { accountDraftKey, sessionOpenedChats } from "./runtime.js";
import { THEME_PRESETS } from "@vyline-dev/themes";
import type { StickerFavorite } from "../../utils/stickerFavorites.js";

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
  | "toggleStickerFavorite"
  | "updateSelf"
> {
  const saveChat = (id: string, key: "pinned" | "muted") => {
    const chat = get().chats.find((c) => c.id === id);
    if (chat) get().savePreferences({ chats: { [id]: { [key]: chat[key] ?? false } } });
  };
  const saveTheme = () => {
    const { theme, chatImage } = splitTheme(get().theme);
    get().savePreferences({ theme });
    get().saveChatImage(chatImage);
  };
  const setOrder = (order: string[]) => {
    set({ customOrder: order });
    get().savePreferences({ customOrder: order });
  };
  return {
    loadAnnouncements: async (chatId) => {
      const { accountId } = get();
      if (!accountId) return;
      try {
        const res = await api.line.announce.getChatRoomAnnouncements(accountId, chatId);
        if (get().accountId !== accountId) return;
        const list = res.ok ? res.data : [];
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

    resetSettings: () => {
      set({
        theme: THEME_PRESETS[0]!,
        settings: createDefaultSettings(),
        sidebarWidth: 360,
      });
      saveTheme();
      setOrder([]);
      get().savePreferences(pickServerSettings(get().settings));
    },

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

    togglePin: (id) => {
      set((st) => ({
        chats: st.chats.map((c) => (c.id === id ? { ...c, pinned: !c.pinned } : c)),
      }));
      saveChat(id, "pinned");
    },

    toggleHide: (id) => get().setHidden(id, !get().chats.find((c) => c.id === id)?.hidden),

    setHidden: (id, hidden) => {
      set((st) => ({ chats: st.chats.map((c) => (c.id === id ? { ...c, hidden } : c)) }));
      get().savePreferences({ chats: { [id]: { hidden } } });
    },

    toggleMute: (id) => {
      set((st) => ({
        chats: st.chats.map((c) => (c.id === id ? { ...c, muted: !c.muted } : c)),
      }));
      saveChat(id, "muted");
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

    setCustomOrder: setOrder,

    reorderChat: (dragId, targetId) => {
      const st = get();
      if (st.settings.chatSort !== "custom" || dragId === targetId) return;
      const order = st.customOrder.length ? [...st.customOrder] : st.chats.map((c) => c.id);
      const from = order.indexOf(dragId);
      const to = order.indexOf(targetId);
      if (from < 0 || to < 0) return;
      order.splice(from, 1);
      order.splice(to, 0, dragId);
      setOrder(order);
    },

    moveChat: (id, dir) => {
      const st = get();
      const order = st.customOrder.length ? [...st.customOrder] : st.chats.map((c) => c.id);
      const i = order.indexOf(id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= order.length) return;
      [order[i], order[j]] = [order[j]!, order[i]!];
      setOrder(order);
    },

    setSidebarWidth: (w) => set({ sidebarWidth: Math.max(260, Math.min(520, w)) }),

    toggleSidebar: () => set((st) => ({ sidebarCollapsed: !st.sidebarCollapsed })),

    setSidebarCollapsed: (v) => set({ sidebarCollapsed: v }),

    openMemberProfile: (chatId, memberId) => set({ memberProfile: { chatId, memberId } }),

    closeMemberProfile: () => set({ memberProfile: null }),

    setTheme: (t) => {
      set({ theme: { ...t } });
      saveTheme();
    },

    updateThemeField: (field, value) => {
      set((st) => ({
        theme: { ...st.theme, [field]: value, id: "custom", name: "カスタム" },
      }));
      saveTheme();
    },

    updateSetting: (k, v) => {
      set((st) => ({ settings: { ...st.settings, [k]: v } }));
      const saved = pickServerSettings({ [k]: v });
      if (Object.keys(saved).length) get().savePreferences(saved);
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

    setLocalName: (chatId, name) => {
      set((st) => ({
        chats: st.chats.map((c) => (c.id === chatId ? { ...c, localName: name || undefined } : c)),
      }));
      get().savePreferences({ chats: { [chatId]: { localName: name } } });
    },

    toggleStickerFavorite: (favorite) => {
      const same = (f: StickerFavorite) => f.type === favorite.type && f.id === favorite.id;
      set(({ stickerFavorites: list }) => ({
        stickerFavorites: list.some(same) ? list.filter((f) => !same(f)) : [...list, favorite],
      }));
      get().savePreferences({ stickerFavorites: get().stickerFavorites });
    },

    updateSelf: (patch) => set((st) => ({ self: { ...st.self, ...patch } })),
  };
}
