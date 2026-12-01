/**
 * LINE データの一括ハイドレーション のスライス。
 */

import type { State, StoreGet, StoreSet } from "./state.js";
import { getDismissedChatMids, getRestoredChatMids } from "../../utils/dismissedChats.js";
import { buildMembersFromMessages, looksLikeMid, mapChat, mapMessage } from "../mappers.js";
import {
  countReceivedMessages,
  resolveInitialUnreadScrollTarget,
} from "../readReceiptSelection.js";
import type { Message } from "../store-types.js";
import { initial } from "./messageUtils.js";
import {
  applyReadWatermarkLocal,
  resolveDeferredPeerMessages,
  withRestoredPrefs,
} from "./readWatermarks.js";
import {
  accountChatKey,
  deferredPeerMessagesByChat,
  messageReactionCache,
  sessionOpenedChats,
} from "./runtime.js";
import type { Message as LineMessage } from "@vyline/types";

export function createHydrateSlice(set: StoreSet, get: StoreGet): Pick<State, "hydrateLineData"> {
  return {
    hydrateLineData: ({ profile, chats, messages, readyChatId, hiddenMids, contactCache }) => {
      // 空 chats で既存 UI を潰さない（bootstrap 前 race）
      if (!chats.length && get().chats.length > 0) {
        if (profile) {
          set((st) => ({
            self: {
              name: profile.displayName || "あなた",
              avatar: initial(profile.displayName),
              avatarUrl: profile.thumbnailUrl || st.self.avatarUrl,
              status: profile.statusMessage || "",
              phoneticName: profile.phoneticName || st.self.phoneticName,
              pictureStatus: profile.pictureStatus || st.self.pictureStatus,
              musicProfile: profile.musicProfile || st.self.musicProfile,
              birthday: profile.birthday?.display || st.self.birthday,
              backgroundUrl: profile.backgroundUrl || st.self.backgroundUrl,
              mid: profile.mid || st.self.mid,
              profileId: profile.profileId || st.self.profileId,
              premium: profile.premium ?? st.self.premium,
            },
          }));
        }
        return;
      }
      const accountId = get().accountId;
      const activeChatId = get().activeChatId;
      const previousChats = new Map(get().chats.map((chat) => [chat.id, chat]));
      const dismissed = accountId ? getDismissedChatMids(accountId) : new Set<string>();
      const restored = accountId ? new Set(getRestoredChatMids(accountId)) : new Set<string>();
      const mappedChats = chats
        .filter((c) => (!dismissed.has(c.mid) || restored.has(c.mid)) && !c.left)
        .map((c) => {
          const base = mapChat(c, hiddenMids.has(c.mid), contactCache);
          const previous = previousChats.get(c.mid);
          const cached = contactCache.get(c.mid);
          const mapped = {
            ...base,
            lastIncomingMessageId: base.lastIncomingMessageId ?? previous?.lastIncomingMessageId,
            avatarUrl: base.avatarUrl || cached?.thumbnailUrl,
            name:
              base.name && !looksLikeMid(base.name)
                ? base.name
                : cached?.name && !looksLikeMid(cached.name)
                  ? cached.name
                  : base.name,
            avatar: initial(
              base.name && !looksLikeMid(base.name)
                ? base.name
                : cached?.name && !looksLikeMid(cached.name)
                  ? cached.name
                  : base.name,
            ),
          };
          const deferred = deferredPeerMessagesByChat.get(c.mid);
          if (deferred && (mapped.lastIncomingMessageId || activeChatId === c.mid)) {
            deferredPeerMessagesByChat.delete(c.mid);
            if (activeChatId !== c.mid && mapped.lastIncomingMessageId) {
              const resolved = resolveDeferredPeerMessages(
                [...deferred.messages.values()],
                mapped,
                deferred.baselineUnread,
              );
              if (resolved) {
                mapped.unread += resolved.unreadCount;
                mapped.lastIncomingMessageId = resolved.lastIncomingMessageId;
              }
            }
          }
          return mapped;
        });
      const liveChatIds = new Set(mappedChats.map((chat) => chat.id));
      for (const chatId of deferredPeerMessagesByChat.keys()) {
        if (!liveChatIds.has(chatId)) deferredPeerMessagesByChat.delete(chatId);
      }

      // hide flag: always preserve prev.hidden when chat already exists,
      // taking precedence over the newly mapped hidden from hiddenMids
      const hiddenByPrev = new Map<string, boolean>();
      mappedChats.forEach((c) => {
        const prev = previousChats.get(c.id);
        if (prev) hiddenByPrev.set(c.id, prev.hidden ?? false);
      });

      const chatId =
        activeChatId && mappedChats.some((c) => c.id === activeChatId) ? activeChatId : null;
      // 1on1 の受信メッセージは from=相手(chatId)/to=自分 になるため、from 側も対象に含める。
      // Keep メモ（自分の mid のトーク）では、自分宛ての 1on1 受信メッセージが全部 to=chatId に
      // 当てはまってしまうので、自分から自分へのメッセージだけに絞る。
      // 読み直し直後は self.mid がまだ空なので、profile と一覧の isSelf も見る
      const selfMid = profile?.mid || get().self.mid;
      const isSelfChat = Boolean(
        chatId && (chatId === selfMid || chats.some((c) => c.mid === chatId && c.isSelf)),
      );
      // Keep メモでは宛先・送信者の欠けたものを許さない（欠けていると別の人のメッセージも残る）。
      // 通常のトークだけ、宛先の無いものを残す従来の扱いにする。
      const chatMessageFilter = (m: LineMessage) => {
        if (isSelfChat) return m.to === chatId && m.from === chatId;
        return !m.to || m.to === chatId || m.from === chatId;
      };
      const mappedMessages =
        chatId && accountId
          ? messages
              .filter(chatMessageFilter)
              .map((m) =>
                mapMessage(
                  m,
                  chatId,
                  accountId,
                  contactCache,
                  get().settings.mediaAutoSave ?? true,
                ),
              )
          : [];
      if (chatId && accountId && mappedMessages.length > 0) {
        const previousById = new Map(get().messages.map((message) => [message.id, message]));
        for (const message of mappedMessages) {
          const previous = previousById.get(message.id);
          if (!previous) continue;
          const readBy = [...new Set([...(previous.readBy ?? []), ...(message.readBy ?? [])])];
          const readCount = Math.max(
            previous.readCount ?? 0,
            message.readCount ?? 0,
            readBy.length,
          );
          if (previous.read || previous.status === "read" || readCount > 0) {
            message.read = true;
            message.status = "read";
            if (readBy.length > 0) message.readBy = readBy;
            if (readCount > 0) message.readCount = readCount;
          }
        }
        const watermark = get().readWatermarks[accountChatKey(accountId, chatId)];
        if (watermark) {
          const patched = applyReadWatermarkLocal(mappedMessages, get().self.mid, watermark, false);
          if (patched) {
            for (const message of mappedMessages) {
              const patch = patched.get(message.id);
              if (patch) Object.assign(message, patch);
            }
          }
        }
      }
      const resolveInitialScroll = Boolean(
        chatId &&
          readyChatId === chatId &&
          get().activeChatId === chatId &&
          get().initialChatScrollPending,
      );
      const initialUnreadCount = get().initialChatScrollUnreadCount;
      const hasUnreadWindow =
        mappedMessages.length === 0 ||
        initialUnreadCount <= countReceivedMessages(mappedMessages, chatId ?? "");
      const canResolveInitialScroll = resolveInitialScroll && hasUnreadWindow;
      const unreadScrollTarget = canResolveInitialScroll
        ? resolveInitialUnreadScrollTarget(
            mappedMessages,
            chatId!,
            get().initialChatScrollMessageId,
            initialUnreadCount,
          )
        : null;

      const members = buildMembersFromMessages(messages.filter(chatMessageFilter), contactCache);

      set((st) => ({
        chats: mappedChats
          .filter((c) => !dismissed.has(c.id) || restored.has(c.id))
          .map((c) => {
            const prev = previousChats.get(c.id);
            const mergedName =
              c.name && !looksLikeMid(c.name)
                ? c.name
                : prev?.name && !looksLikeMid(prev.name)
                  ? prev.name
                  : c.name;
            const hiddenFromPrev = hiddenByPrev.get(c.id);
            return prev
              ? {
                  ...c,
                  name: mergedName,
                  avatar: initial(mergedName),
                  avatarUrl: c.avatarUrl || prev.avatarUrl,
                  pinned: prev.pinned,
                  muted: prev.muted,
                  hidden: hiddenFromPrev ?? prev.hidden,
                  localName: prev.localName,
                  members: c.members ?? prev.members,
                }
              : withRestoredPrefs(c);
          }),
        messages: (() => {
          if (!chatId) return st.messages;
          // Keep メモでは、直す前に入り込んだ他の人のメッセージがストアに残っていることがあるので、
          // 既存のメッセージも自分のものだけに絞り直す
          const existingChat = st.messages.filter(
            (m) =>
              m.chatId === chatId && (!isSelfChat || m.authorId === "me" || m.authorId === chatId),
          );
          const pending = existingChat.filter(
            (m) =>
              m.id.startsWith("pending_") ||
              m.status === "sending" ||
              m.status === "failed" ||
              m.status === "uncertain",
          );
          const merged = new Map<string, Message>();
          for (const m of existingChat) merged.set(m.id, m);
          for (const m of mappedMessages) {
            if (m.reactions?.length) messageReactionCache.set(m.id, m.reactions);
            else messageReactionCache.delete(m.id);
            merged.set(m.id, m);
          }
          for (const m of pending) {
            if (!merged.has(m.id)) merged.set(m.id, m);
          }
          const forChat = [...merged.values()].sort((a, b) => {
            if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
            return a.id.localeCompare(b.id);
          });
          return [...st.messages.filter((m) => m.chatId !== chatId), ...forChat];
        })(),
        activeChatId: chatId,
        ...(resolveInitialScroll
          ? {
              ...(canResolveInitialScroll
                ? {
                    initialChatScrollMessageId: unreadScrollTarget,
                    initialChatScrollUnreadCount: 0,
                  }
                : {}),
              initialChatScrollPending: !canResolveInitialScroll,
            }
          : {}),
        customOrder: st.customOrder.length ? st.customOrder : mappedChats.map((c) => c.id),
        self: profile
          ? {
              name: profile.displayName || "あなた",
              avatar: initial(profile.displayName),
              avatarUrl: profile.thumbnailUrl || st.self.avatarUrl,
              status: profile.statusMessage || "",
              phoneticName: profile.phoneticName || st.self.phoneticName,
              pictureStatus: profile.pictureStatus || st.self.pictureStatus,
              musicProfile: profile.musicProfile || st.self.musicProfile,
              birthday: profile.birthday?.display || st.self.birthday,
              backgroundUrl: profile.backgroundUrl || st.self.backgroundUrl,
              mid: profile.mid || st.self.mid,
              profileId: profile.profileId || st.self.profileId,
              premium: profile.premium ?? st.self.premium,
            }
          : st.self,
      }));

      if (chatId) {
        set((st) => ({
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
        }));
      }
      if (resolveInitialScroll && get().settings.readReceipts && sessionOpenedChats.has(chatId!)) {
        void get().markChatRead(chatId!);
      }
    },
  };
}
