/**
 * 受信メッセージのマージ・取り消し・リアクション のスライス。
 */

import type { State, StoreGet, StoreSet } from "./state.js";
import { api } from "../../api/client.js";
import { looksLikeMid, mapMember, mapMessage } from "../mappers.js";
import type { Message, MessageState } from "../store-types.js";
import {
  buildContactCache,
  mergePreservingComboStickerPreview,
  messagePreview,
  snapshotFromMessage,
} from "./messageUtils.js";
import {
  advanceChatMessageIdWatermark,
  applyReadWatermarkLocal,
  deferPeerMessages,
  isAfterChatMessageWatermark,
} from "./readWatermarks.js";
import { accountChatKey, contactFetched, sessionOpenedChats } from "./runtime.js";

export function createIncomingSlice(
  set: StoreSet,
  get: StoreGet,
): Pick<
  State,
  | "mergeIncomingMessages"
  | "applyRevoked"
  | "fetchMessageHistory"
  | "restoreRevokedMessage"
  | "setMessageReaction"
> {
  return {
    mergeIncomingMessages: (chatId, incoming, opts) => {
      const { accountId, activeChatId, messages, chats } = get();
      if (!accountId || incoming.length === 0) return;

      const silent = opts?.silent === true;
      // 非表示/非フォーカスのまま既読を送ると、利用者が読む前に相手側で既読になる。
      // Desktop 準拠: 実際に見ているときだけ既読し、見ていない間は未読を進める。
      // 復帰時は lib/store.ts の resendReadOnFocus が既読を再送し未読をリセットする。
      const chatInView =
        activeChatId === chatId &&
        (typeof document === "undefined" ||
          (document.visibilityState === "visible" && document.hasFocus()));
      const contactCache = buildContactCache(chats);
      const mapped = incoming.map((m) =>
        mapMessage(m, chatId, accountId, contactCache, get().settings.mediaAutoSave ?? true),
      );
      const incomingById = new Map(mapped.map((m) => [m.id, m]));
      const existingForChat = messages.filter((m) => m.chatId === chatId);
      const existingById = new Map(existingForChat.map((message) => [message.id, message]));
      const existingIds = new Set(existingById.keys());
      const fresh = mapped.filter((m) => !existingIds.has(m.id));

      // 既存メッセージにもリアクションや状態の更新を反映（同期で re-fetch された場合）
      const hasUpdates = [...incomingById.values()].some((m) => {
        if (!existingIds.has(m.id)) return false;
        const existing = existingById.get(m.id);
        if (!existing) return false;
        if (
          m.reactions?.length &&
          JSON.stringify(m.reactions) !== JSON.stringify(existing.reactions)
        )
          return true;
        if (m.messageState?.startsWith("revoked") && !existing.messageState?.startsWith("revoked"))
          return true;
        return false;
      });
      if (fresh.length === 0 && !hasUpdates) return;

      // キャッシュ済み既読ウォーターマークを新着にも即適用（RPC なしで既読化）
      const cachedWm = accountId
        ? get().readWatermarks[accountChatKey(accountId, chatId)]
        : undefined;
      if (cachedWm) {
        const patched = applyReadWatermarkLocal(mapped, get().self.mid, cachedWm, false);
        if (patched) {
          for (const m of mapped) {
            const p = patched.get(m.id);
            if (p) Object.assign(m, p);
          }
        }
      }

      const latest = fresh.length
        ? fresh.reduce((a, b) => (a.createdAt >= b.createdAt ? a : b))
        : undefined;
      const incomingFromPeer = fresh.filter((m) => m.authorId !== "me").length;

      // Inactive chats need only their sidebar summary and unread count in
      // memory. Their message page is reloaded from SQLite when opened.
      if (activeChatId !== chatId) {
        set((st) => ({
          chats: st.chats.map((chat) => {
            if (chat.id !== chatId) return chat;
            // 読み直し直後はメッセージ本体が未ロードなので、API 一覧の最終 ID を
            // watermark にして、既に一覧へ反映済みの受信だけを未読数から除外する。
            const countedFromPeer = fresh.filter(
              (m) => m.authorId !== "me" && isAfterChatMessageWatermark(m.id, m.createdAt, chat),
            );
            if (!silent && !chat.lastIncomingMessageId) {
              deferPeerMessages(
                chatId,
                fresh.filter(
                  (message) =>
                    message.authorId !== "me" &&
                    !isAfterChatMessageWatermark(message.id, message.createdAt, chat),
                ),
                chat.unread,
              );
            }
            const newFromPeer = countedFromPeer.length;
            return {
              ...chat,
              unread: silent ? chat.unread : chat.unread + newFromPeer,
              ...(latest
                ? {
                    lastIncomingMessageId: advanceChatMessageIdWatermark(
                      chat.lastIncomingMessageId,
                      chat.lastMessageTime,
                      countedFromPeer,
                    ),
                    lastMessagePreview: messagePreview(latest),
                    lastMessageTime: Math.max(chat.lastMessageTime ?? 0, latest.createdAt),
                  }
                : {}),
            };
          }),
        }));
        return;
      }

      set((st) => {
        const withUpdates = hasUpdates
          ? st.messages.map((m) => {
              if (m.chatId !== chatId) return m;
              const upd = incomingById.get(m.id);
              if (!upd) return m;
              const reactionChanged = JSON.stringify(upd.reactions) !== JSON.stringify(m.reactions);
              const revokedChanged =
                upd.messageState?.startsWith("revoked") && !m.messageState?.startsWith("revoked");
              if (!reactionChanged && !revokedChanged) return m;
              const updated = { ...m };
              if (reactionChanged) {
                updated.reactions = upd.reactions;
              }
              if (revokedChanged) {
                updated.messageState = upd.messageState;
                updated.revokedSnapshot =
                  m.revokedSnapshot ?? upd.revokedSnapshot ?? snapshotFromMessage(m);
                const prevState = m.messageState ?? "normal";
                updated.history = [
                  ...(m.history ?? []),
                  {
                    state: prevState,
                    text: m.text ?? null,
                    contentType: m.kind,
                    updatedTime: Date.now(),
                  },
                ];
                updated.text = undefined;
              }
              return mergePreservingComboStickerPreview(m, updated);
            })
          : st.messages;
        const trimmed: Message[] = [];
        const mergedById = new Map<string, Message>();
        for (const message of withUpdates) {
          if (message.chatId === chatId) mergedById.set(message.id, message);
          else trimmed.push(message);
        }
        for (const message of fresh) mergedById.set(message.id, message);
        const forChat = [...mergedById.values()].sort((a, b) => a.createdAt - b.createdAt);
        return {
          messages: [...trimmed, ...forChat],
          chats: st.chats.map((c) => {
            if (c.id !== chatId) return c;
            return {
              ...c,
              unread: chatInView || silent ? c.unread : c.unread + incomingFromPeer,
              ...(latest
                ? {
                    lastMessagePreview: messagePreview(latest),
                    lastMessageTime: Math.max(c.lastMessageTime ?? 0, latest.createdAt),
                    lastIncomingMessageId: advanceChatMessageIdWatermark(
                      c.lastIncomingMessageId,
                      c.lastMessageTime,
                      fresh.filter((message) => message.authorId !== "me"),
                    ),
                  }
                : {}),
            };
          }),
        };
      });

      if (activeChatId === chatId && !silent && sessionOpenedChats.has(chatId)) {
        if (get().settings.readReceipts && chatInView) void get().markChatRead(chatId);
        for (const m of fresh) {
          const contactKey = accountChatKey(accountId, m.authorId);
          if (m.authorId !== "me" && !contactFetched.has(contactKey)) {
            if (contactFetched.size >= 5000) {
              const iter = contactFetched.values();
              for (let i = 0; i < 500; i++) contactFetched.delete(iter.next().value!);
            }
            contactFetched.add(contactKey);
            void api.line.getContact(accountId, m.authorId).then((res) => {
              if (!res.ok || !res.profile) return;
              set((st) => ({
                chats: st.chats.map((c) => {
                  if (c.id !== chatId) return c;
                  const members = [...(c.members ?? [])];
                  const i = members.findIndex((x) => x.id === m.authorId);
                  const name = res.profile!.displayName;
                  const thumbnailUrl = res.profile!.thumbnailUrl;
                  if (i >= 0) {
                    members[i] = {
                      ...members[i]!,
                      name: name && !looksLikeMid(name) ? name : members[i]!.name,
                      avatarUrl: thumbnailUrl || members[i]!.avatarUrl,
                    };
                  } else {
                    members.push(mapMember(m.authorId, name, thumbnailUrl));
                  }
                  return { ...c, members };
                }),
              }));
            });
          }
        }
      }
    },

    applyRevoked: (chatId, messageId) => {
      set((st) => {
        const msgs = st.messages.map((m) => {
          if (m.chatId !== chatId || m.id !== messageId) return m;
          const prevState = m.messageState ?? "normal";
          const history = [
            ...(m.history ?? []),
            {
              state: prevState,
              text: m.text ?? null,
              contentType: m.kind,
              updatedTime: Date.now(),
            },
          ];
          return {
            ...m,
            messageState: (m.authorId === "me"
              ? "revoked-by-self"
              : "revoked-by-other") as MessageState,
            history,
            revokedSnapshot: m.revokedSnapshot ?? snapshotFromMessage(m),
            text: undefined,
          };
        });
        if (msgs.every((m, i) => m === st.messages[i])) return st;
        return { messages: msgs };
      });
    },

    fetchMessageHistory: async (chatId, messageId) => {
      const { accountId, demoMode } = get();
      if (demoMode) {
        return get().messages.find((message) => message.id === messageId)?.history ?? [];
      }
      if (!accountId) return [];
      const res = await api.line.getMessageHistory(accountId, chatId, messageId);
      if (res.ok) return res.history ?? [];
      return [];
    },

    restoreRevokedMessage: async (chatId, messageId) => {
      const { accountId, demoMode } = get();
      if (!accountId && !demoMode) return;
      const initial = get().messages.find(
        (message) => message.chatId === chatId && message.id === messageId,
      );
      if (!initial || initial.messageState !== "revoked-by-self") return;
      if (
        !initial.revokedSnapshot &&
        !initial.history?.some((entry) => entry.state === "normal" || entry.state === "edited")
      ) {
        window.alert("復元できる元のメッセージがありません");
        return;
      }
      if (!demoMode) {
        try {
          const result = await api.line.restoreRevokedMessage(accountId!, chatId, messageId);
          if (get().accountId !== accountId) return;
          if (!result.ok) {
            get().showNotice(result.error ?? "取り消し表示の解除に失敗しました");
            return;
          }
        } catch (error) {
          if (get().accountId !== accountId) return;
          get().showNotice(
            error instanceof Error ? error.message : "取り消し表示の解除に失敗しました",
          );
          return;
        }
      }
      const msg = get().messages.find(
        (message) => message.chatId === chatId && message.id === messageId,
      );
      if (!msg || msg.messageState !== "revoked-by-self") return;
      const snapshot = msg.revokedSnapshot;
      const lastNormal = [...(msg.history ?? [])]
        .reverse()
        .find((entry) => entry.state === "normal" || entry.state === "edited");
      if (!snapshot && !lastNormal) return;
      const historyEntry = {
        state: "normal" as const,
        text: msg.text ?? null,
        contentType: msg.kind,
        updatedTime: Date.now(),
      };
      set((st) => ({
        messages: st.messages.map((message) =>
          message.chatId === chatId &&
          message.id === messageId &&
          message.messageState === "revoked-by-self"
            ? {
                ...message,
                ...snapshot,
                messageState: (snapshot?.messageState ??
                  (lastNormal?.state === "edited" ? "edited" : "normal")) as MessageState,
                history: [...(message.history ?? []), historyEntry],
                ...(snapshot
                  ? { revokedSnapshot: snapshot }
                  : message.revokedSnapshot
                    ? { revokedSnapshot: message.revokedSnapshot }
                    : {}),
                text: snapshot?.text ?? lastNormal?.text ?? undefined,
              }
            : message,
        ),
      }));
      if (demoMode) get().showNotice("取り消したメッセージをデモ復元しました");
    },

    setMessageReaction: (messageId, reaction, myMid) => {
      const typeNum = (
        { NICE: 2, LOVE: 3, FUN: 4, AMAZING: 5, SAD: 6, OMG: 7 } as Record<string, number>
      )[reaction];
      if (reaction !== "UNDO" && !typeNum) return;
      set((st) => {
        const msgs = st.messages.map((m) => {
          if (m.id !== messageId) return m;
          const mine = m.reactions?.filter((r) => r.fromMid === myMid) ?? [];
          let next = m.reactions ?? [];
          // 自分が既に別リアクションしていれば置き換え（LINE はメッセージごとに 1 つ）
          if (mine.length) {
            next = next.filter((r) => r.fromMid !== myMid);
          }
          if (reaction !== "UNDO") {
            next = [...next, { fromMid: myMid, atMillis: Date.now(), type: typeNum! }];
          }
          return { ...m, reactions: next.length ? next : undefined };
        });
        if (msgs.every((m, i) => m === st.messages[i])) return st;
        return { messages: msgs };
      });
    },
  };
}
