/**
 * チャット一覧・履歴の再取得 のスライス。
 */

import type { State, StoreGet, StoreSet } from "./state.js";
import { api } from "../../api/client.js";
import { getDismissedChatMids, getRestoredChatMids } from "../../utils/dismissedChats.js";
import {
  buildMembersFromMessages,
  looksLikeMid,
  mapChat,
  mapMessage,
  type ContactInfo,
} from "../mappers.js";
import type { Message, MessageState } from "../store-types.js";
import { initial, mergePreservingComboStickerPreview } from "./messageUtils.js";
import { withRestoredPrefs } from "./readWatermarks.js";
import {
  RECENTLY_READ_WINDOW_MS,
  accountChatKey,
  recentlyReadAt,
  sessionOpenedChats,
  windowInView,
} from "./runtime.js";

export function createRefreshSlice(
  set: StoreSet,
  get: StoreGet,
): Pick<State, "refreshChats" | "refreshChatsSilently" | "refreshMessages"> {
  return {
    refreshChats: async () => {
      const { accountId } = get();
      if (!accountId) return;
      set({ loadingChats: true });
      try {
        await get().refreshChatsSilently();
      } finally {
        if (get().accountId === accountId) set({ loadingChats: false });
      }
    },

    refreshChatsSilently: async () => {
      const { accountId } = get();
      if (!accountId) return;
      try {
        const res = await api.line.getMessageBoxes(accountId, { light: true, refresh: true });
        if (get().accountId !== accountId) return;
        if (res.ok && res.chats) {
          // 空の定期応答は一時的な未取得として扱い、表示中キャッシュを消さない。
          if (res.chats.length === 0 && get().chats.length > 0) return;
          const hidden = new Set(
            get()
              .chats.filter((c) => c.hidden)
              .map((c) => c.id),
          );
          const dismissed = getDismissedChatMids(accountId);
          const restored = new Set(getRestoredChatMids(accountId));
          set((st) => {
            const chats = res.chats
              .filter((c) => (!dismissed.has(c.mid) || restored.has(c.mid)) && !c.left)
              .map((c) => {
                const base = mapChat(c, hidden.has(c.mid));
                const prev = st.chats.find((p) => p.id === c.mid);
                const name =
                  base.name && !looksLikeMid(base.name)
                    ? base.name
                    : prev?.name && !looksLikeMid(prev.name)
                      ? prev.name
                      : base.name;
                const recentlyKey = accountChatKey(accountId, c.mid);
                const recentAt = recentlyReadAt.get(recentlyKey);
                const isRecentlyRead =
                  recentAt != null && Date.now() - recentAt < RECENTLY_READ_WINDOW_MS;
                const serverUnread = c.unreadCount ?? prev?.unread ?? 0;
                const nextUnread =
                  isRecentlyRead && serverUnread > 0 && st.activeChatId !== c.mid
                    ? 0
                    : serverUnread;
                return prev
                  ? {
                      ...base,
                      name,
                      avatar: initial(name),
                      avatarUrl: base.avatarUrl || prev.avatarUrl,
                      pinned: prev.pinned,
                      muted: prev.muted,
                      hidden: prev.hidden,
                      localName: prev.localName,
                      members: prev.members,
                      // 見ていない間は選択中でも未読を消さない（読む前にバッジが消える）。
                      // 復帰時に resendReadOnFocus が既読を送り未読をリセットする。
                      unread: st.activeChatId === c.mid && windowInView() ? 0 : nextUnread,
                      lastMessagePreview:
                        c.lastMessagePreview && c.lastMessagePreview !== "暗号化メッセージ"
                          ? c.lastMessagePreview
                          : prev.lastMessagePreview,
                      lastMessageTime: c.lastMessageTime ?? prev.lastMessageTime,
                    }
                  : withRestoredPrefs(base);
              });
            const activeChatId =
              st.activeChatId && chats.some((chat) => chat.id === st.activeChatId)
                ? st.activeChatId
                : null;
            const activeChatWasRemoved = st.activeChatId !== null && activeChatId === null;
            return {
              chats,
              ...(activeChatWasRemoved
                ? {
                    activeChatId: null,
                    ...(st.screen === "chat"
                      ? {
                          screen: "home" as const,
                          messages: [],
                          initialChatScrollMessageId: null,
                          initialChatScrollUnreadCount: 0,
                        }
                      : {}),
                  }
                : {}),
            };
          });
        }
      } catch {
        /* silent */
      }
    },

    refreshMessages: async (chatId, opts) => {
      const { accountId } = get();
      if (!accountId || !chatId) return;
      const showLoading = !get().messages.some((m) => m.chatId === chatId);
      if (showLoading) set({ loadingMessages: true });
      try {
        const res = await api.line.getPreviousMessagesV2WithRequest(accountId, chatId, 50, {
          force: opts?.force === true,
        });
        if (get().accountId !== accountId) return;
        if (res.ok && res.messages) {
          const asc = [...res.messages].reverse();
          const contactCache = new Map<string, ContactInfo>();
          for (const c of get().chats) {
            contactCache.set(c.id, {
              name: c.name,
              thumbnailUrl: c.avatarUrl,
            });
            for (const m of c.members ?? []) {
              contactCache.set(m.id, { name: m.name, thumbnailUrl: m.avatarUrl });
            }
          }
          const mapped = asc.map((m) =>
            mapMessage(m, chatId, accountId, contactCache, get().settings.mediaAutoSave ?? true),
          );
          const members = buildMembersFromMessages(asc, contactCache);
          set((st) => {
            const mappedIds = new Set(mapped.map((m) => m.id));
            const existingChat = st.messages.filter((m) => m.chatId === chatId);
            const prevById = new Map(existingChat.map((m) => [m.id, m]));
            // 既読フラグ・既読者リストは一度取得できたらサーバ欠落でも落とさない
            for (let i = 0; i < mapped.length; i++) {
              const m = mapped[i]!;
              const prev = prevById.get(m.id);
              if (m.authorId === "me" && prev?.read && !m.read) {
                mapped[i] = {
                  ...m,
                  read: true,
                  status: "read",
                  readBy: m.readBy?.length ? m.readBy : prev.readBy,
                  readCount: m.readCount ?? prev.readCount,
                };
              } else if (
                m.authorId === "me" &&
                prev?.readBy?.length &&
                (!m.readBy?.length || !m.read)
              ) {
                mapped[i] = {
                  ...m,
                  read: true,
                  readBy: prev.readBy,
                  readCount: m.readCount ?? prev.readCount,
                };
              } else if (
                m.authorId === "me" &&
                prev?.readBy?.length &&
                m.readBy?.length &&
                prev.readBy.length > m.readBy.length
              ) {
                mapped[i] = {
                  ...m,
                  read: true,
                  readBy: prev.readBy,
                  readCount: m.readCount ?? prev.readCount,
                };
              }
              if (prev?.history?.length && !m.history?.length) {
                mapped[i] = { ...m, history: prev.history };
              }
              if (
                prev?.messageState?.startsWith("revoked") &&
                !m.messageState?.startsWith("revoked")
              ) {
                mapped[i] = { ...m, messageState: prev.messageState };
              }
              // メッセージステートが undefined の場合もローカルの取り消し状態を優先
              // （サーバが取り消し未処理の場合の fallback）
              if (
                prev?.messageState === "revoked-by-self" &&
                m.messageState !== "revoked-by-self" &&
                // undefined や normal になっている場合はローカル状態を優先
                (m.messageState === undefined || m.messageState === "normal")
              ) {
                mapped[i] = { ...m, messageState: "revoked-by-self" as MessageState };
              }
              if (prev?.revokedSnapshot && !m.revokedSnapshot) {
                mapped[i] = { ...m, revokedSnapshot: prev.revokedSnapshot };
              }
              if (prev && mapped[i]) {
                mapped[i] = mergePreservingComboStickerPreview(prev, mapped[i]);
              }
            }
            // pending / 送信直後の確定メッセージをサーバ欠落時も残す
            const keep = existingChat.filter((m) => {
              if (mappedIds.has(m.id)) return false;
              if (
                m.id.startsWith("pending_") ||
                m.status === "sending" ||
                m.status === "failed" ||
                m.status === "uncertain"
              ) {
                // 同内容がサーバに載ったら捨てる
                if (m.kind === "text" && m.text) {
                  return !mapped.some(
                    (x) =>
                      x.authorId === "me" &&
                      x.kind === "text" &&
                      x.text === m.text &&
                      Math.abs(x.createdAt - m.createdAt) < 120_000,
                  );
                }
                if (m.kind === "sticker" && m.sticker) {
                  return !mapped.some(
                    (x) =>
                      x.authorId === "me" &&
                      x.kind === "sticker" &&
                      x.sticker === m.sticker &&
                      Math.abs(x.createdAt - m.createdAt) < 120_000,
                  );
                }
                if (m.kind === "image" || m.kind === "video") {
                  // 送信直後の楽観画像は、確定メッセージが届いたら破棄（2 分以内）
                  return !mapped.some(
                    (x) =>
                      x.authorId === "me" &&
                      (x.kind === "image" || x.kind === "video") &&
                      Math.abs(x.createdAt - m.createdAt) < 120_000,
                  );
                }
                return true;
              }
              // 送信 API で確定した直後の自分メッセージ（サーバ結果にまだ無い）
              if (
                m.authorId === "me" &&
                Date.now() - m.createdAt < 120_000 &&
                (m.status === "sent" || m.status === "read")
              ) {
                return true;
              }
              return false;
            });
            // refresh は最新50件を「置換」するのではなく、現在保持している履歴へ重ねる。
            // これにより送信・既読更新・手動 refresh 後も読み込み済みの古い履歴を維持する。
            const mergedMap = new Map<string, Message>();
            for (const m of existingChat) {
              if (m.id.startsWith("pending_") || m.status === "sending" || m.status === "failed") {
                continue;
              }
              mergedMap.set(m.id, m);
            }
            for (const m of mapped) mergedMap.set(m.id, m);
            for (const m of keep) {
              if (!mergedMap.has(m.id)) mergedMap.set(m.id, m);
            }
            const forChat = [...mergedMap.values()].sort((a, b) => {
              if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
              return a.id.localeCompare(b.id);
            });
            return {
              messages:
                st.activeChatId === chatId
                  ? [...st.messages.filter((m) => m.chatId !== chatId), ...forChat]
                  : st.messages,
              chats: st.chats.map((c) =>
                c.id === chatId && c.type === "group"
                  ? {
                      ...c,
                      members: members.map((m) => {
                        const prev = c.members?.find((p) => p.id === m.id);
                        const name =
                          m.name && !looksLikeMid(m.name)
                            ? m.name
                            : prev?.name && !looksLikeMid(prev.name)
                              ? prev.name
                              : m.name;
                        return {
                          ...m,
                          name,
                          avatar: initial(name),
                          avatarUrl: m.avatarUrl || prev?.avatarUrl,
                        };
                      }),
                    }
                  : c,
              ),
            };
          });
          if (get().activeChatId === chatId && sessionOpenedChats.has(chatId)) {
            if (get().settings.readReceipts) void get().markChatRead(chatId);
            // 既読送信をOFFにしても、自分の送信メッセージの既読状態取得は継続する。
            void get().refreshReadReceipts(chatId);
          }
        }
      } finally {
        if (showLoading && get().accountId === accountId) set({ loadingMessages: false });
      }
    },
  };
}
