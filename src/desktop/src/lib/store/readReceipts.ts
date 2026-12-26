/**
 * 既読送信と既読者ウォーターマークの取得 のスライス。
 */

import type { State, StoreGet, StoreSet } from "./state.js";
import { api } from "../../api/client.js";
import { looksLikeMid, mapMember } from "../mappers.js";
import {
  findLatestReceivedMessage,
  markReceivedMessagesReadThrough,
  rollbackReceiptAttempt,
} from "../readReceiptSelection.js";
import {
  applyReadWatermarkLocal,
  isMessageIdAtOrAfter,
  isReceiptMarkerAtOrAfter,
  mergeReadWatermarks,
} from "./readWatermarks.js";
import {
  BOX_AHEAD_TOLERANCE_MS,
  MAX_CACHED_READ_CHATS,
  READ_WATERMARK_TTL_MS,
  accountChatKey,
  contactFetched,
  getReadReceiptGeneration,
  markReadInflight,
  readReceiptCheckedChats,
  readReceiptForceInflight,
  readReceiptInflight,
  readReceiptResolvedIds,
  readReceiptSent,
  recentlyReadAt,
} from "./runtime.js";

export function createReadReceiptsSlice(
  set: StoreSet,
  get: StoreGet,
): Pick<State, "markRead" | "markChatRead" | "markAllChatsRead" | "refreshReadReceipts"> {
  return {
    markRead: async (messageId) => {
      const { activeChatId } = get();
      if (!activeChatId) return;
      await get().markChatRead(activeChatId, messageId);
    },

    markChatRead: async (id, target) => {
      const force = typeof target === "object" && target?.force === true;
      const requestedMessageId = typeof target === "string" ? target : undefined;
      const { accountId, messages, settings, readDisabledMids, demoMode, preferencesReady } = get();
      const latest = findLatestReceivedMessage(messages, id);
      const last =
        (requestedMessageId
          ? messages.find(
              (message) =>
                message.chatId === id &&
                message.id === requestedMessageId &&
                message.authorId !== "me" &&
                !message.id.startsWith("pending_"),
            )
          : undefined) ?? latest;
      // 一覧（MessageBox）の最後のメッセージが履歴のどれよりも新しいときは、履歴の最新受信まで
      // 既読にしても未読が消えない（LINE の通知メッセージなど、履歴の取得に出てこないメッセージが
      // ある）。id を付けずに送り、バックエンドに MessageBox の lastDeliveredMessageId まで既読に
      // させる。開いた時点で一覧の未読は 0 にされるので、未読の数では判定しない。
      // 一覧の時刻は配信時刻のこともあり、作成時刻より少し後になるので余裕を持たせる。
      const boxTime = get().chats.find((c) => c.id === id)?.lastMessageTime ?? 0;
      const boxMessageId = get().chats.find((c) => c.id === id)?.lastMessageId;
      let newestInHistory = 0;
      let newestHistoryMessageId: string | undefined;
      for (const message of messages) {
        if (message.chatId !== id || message.id.startsWith("pending_")) continue;
        if (message.createdAt > newestInHistory) {
          newestInHistory = message.createdAt;
          newestHistoryMessageId = message.id;
        } else if (message.createdAt === newestInHistory && newestHistoryMessageId) {
          try {
            if (BigInt(message.id) > BigInt(newestHistoryMessageId)) {
              newestHistoryMessageId = message.id;
            }
          } catch {
            /* same-time opaque IDs keep the existing history head */
          }
        }
      }
      let boxIdIsAhead = false;
      if (boxMessageId && newestHistoryMessageId) {
        try {
          boxIdIsAhead = BigInt(boxMessageId) > BigInt(newestHistoryMessageId);
        } catch {
          /* Fall back to the delivery-time comparison below. */
        }
      }
      const boxIsAhead =
        !requestedMessageId && (boxIdIsAhead || boxTime > newestInHistory + BOX_AHEAD_TOLERANCE_MS);
      const localKey = accountId ? accountChatKey(accountId, id) : null;
      if (localKey) recentlyReadAt.set(localKey, Date.now());
      set((st) => {
        const nextMessages = last
          ? markReceivedMessagesReadThrough(st.messages, id, last)
          : st.messages;
        const hasUnreadChat = st.chats.some((chat) => chat.id === id && chat.unread !== 0);
        if (nextMessages === st.messages && !hasUnreadChat) return st;
        return {
          chats: hasUnreadChat
            ? st.chats.map((chat) => (chat.id === id ? { ...chat, unread: 0 } : chat))
            : st.chats,
          messages: nextMessages,
        };
      });
      if (demoMode) return true;
      // 設定を読めるまでは、既読を送ってよいか分からない。読めたら preferences.ts が送り直す。
      if (accountId && !force && !preferencesReady) return false;
      if (!accountId || (!force && (!settings.readReceipts || readDisabledMids[id]))) return true;
      const lastId = boxIsAhead ? boxMessageId : last?.id;
      // 同じ最終メッセージへの既読は再送しない。ID が無い場合のみ一覧時刻へフォールバックする。
      const sentMarker = lastId ?? (boxIsAhead ? `box:${boxTime}` : undefined);
      const receiptKey = accountChatKey(accountId, id);
      const pending = markReadInflight.get(receiptKey);
      if (pending) {
        const sameTarget = sentMarker === pending.marker;
        const alreadyCoversId =
          Boolean(lastId && pending.messageId) && isMessageIdAtOrAfter(pending.messageId, lastId!);
        if (sameTarget || alreadyCoversId || (!sentMarker && !pending.marker)) {
          return pending.promise;
        }
        await pending.promise;
        if (get().accountId !== accountId) return false;
        return get().markChatRead(id, target);
      }
      const prev = readReceiptSent.get(receiptKey);
      if (!force && !sentMarker && prev) return true;
      if (
        !force &&
        sentMarker &&
        prev &&
        isReceiptMarkerAtOrAfter(prev, sentMarker, readReceiptResolvedIds.get(receiptKey))
      ) {
        return true;
      }
      if (sentMarker) {
        readReceiptSent.set(receiptKey, sentMarker);
        readReceiptResolvedIds.delete(receiptKey);
      }
      let request!: Promise<boolean>;
      request = (async () => {
        try {
          const result = await api.line.sendChatChecked(accountId, id, lastId);
          if (!result.ok || !result.lastMessageId?.trim()) {
            throw new Error("既読の送信に失敗しました");
          }
          readReceiptSent.set(receiptKey, sentMarker ?? result.lastMessageId.trim());
          readReceiptResolvedIds.set(receiptKey, result.lastMessageId.trim());
          return true;
        } catch {
          if (sentMarker) {
            rollbackReceiptAttempt(readReceiptSent, receiptKey, sentMarker);
            readReceiptResolvedIds.delete(receiptKey);
          }
          if (localKey) recentlyReadAt.delete(localKey);
          if (force) {
            get().showNotice(
              "既読を送信できませんでした。接続を確認して、もう一度お試しください。",
            );
          }
          return false;
        } finally {
          if (markReadInflight.get(receiptKey)?.promise === request) {
            markReadInflight.delete(receiptKey);
          }
        }
      })();
      markReadInflight.set(receiptKey, {
        messageId: lastId ?? "",
        marker: sentMarker,
        promise: request,
      });
      return request;
    },

    markAllChatsRead: async () => {
      const { accountId, demoMode } = get();
      if (demoMode || !accountId) return;
      const unreadChatIds = get()
        .chats.filter((chat) => chat.unread > 0)
        .map((chat) => chat.id);
      if (unreadChatIds.length === 0) return;
      for (const chatId of unreadChatIds) {
        recentlyReadAt.set(accountChatKey(accountId, chatId), Date.now());
      }
      // バックエンドの bulk API で一括既読（個別ループより高速）
      try {
        await api.line.markAllAsRead(accountId, unreadChatIds);
      } catch {
        // フォールバック: 個別既読を試す
        for (const chatId of unreadChatIds) {
          try {
            await api.line.sendChatChecked(accountId, chatId);
          } catch {}
        }
      }
      set((st) => ({
        chats: st.chats.map((chat) =>
          unreadChatIds.includes(chat.id) ? { ...chat, unread: 0 } : chat,
        ),
        messages: st.messages.map((message) =>
          unreadChatIds.includes(message.chatId) && message.authorId !== "me"
            ? { ...message, read: true, status: "read" }
            : message,
        ),
      }));
    },

    refreshReadReceipts: async (chatId, opts) => {
      const accountId = get().accountId;
      if (!accountId) return;
      const generation = getReadReceiptGeneration();
      const chatKey = accountChatKey(accountId, chatId);
      const inflight = readReceiptInflight.get(chatKey);
      if (inflight) {
        if (!opts?.force) return inflight;
        const forced = readReceiptForceInflight.get(chatKey);
        if (forced) return forced;
        const followup = inflight.then(() =>
          get().accountId === accountId
            ? get().refreshReadReceipts(chatId, { force: true })
            : undefined,
        );
        readReceiptForceInflight.set(chatKey, followup);
        const clearForced = () => {
          if (readReceiptForceInflight.get(chatKey) === followup) {
            readReceiptForceInflight.delete(chatKey);
          }
        };
        void followup.then(clearForced, clearForced);
        return followup;
      }

      let task!: Promise<void>;
      task = (async () => {
        const { messages } = get();
        const chatMessages = messages.filter((m) => m.chatId === chatId);
        const myMessages = chatMessages.filter(
          (m) =>
            m.authorId === "me" &&
            !m.id.startsWith("pending_") &&
            !m.messageState.startsWith("revoked"),
        );
        if (myMessages.length === 0) return;

        // DM は未読の自分の送信を相手が読むまで追跡する。
        // グループは既読者が増える可能性があるため、直近15分を追跡する。
        const needsPoll = myMessages.some((m) => {
          if (chatId.startsWith("u")) return !m.read && m.status !== "read";
          return Date.now() - m.createdAt < 15 * 60_000;
        });

        // キャッシュ済みウォーターマークがあれば先にローカル適用（読み込み高速化）
        // needsPoll に関係なく適用する（古いチャットを開き直したときも既読状態を即反映）
        const cached = get().readWatermarks[chatKey];
        if (cached) {
          const patched = applyReadWatermarkLocal(
            chatMessages,
            get().self.mid,
            cached,
            opts?.force === true,
          );
          if (patched) {
            set((st) => ({
              messages: st.messages.map((m) =>
                m.chatId === chatId && patched.get(m.id) ? { ...m, ...patched.get(m.id) } : m,
              ),
            }));
          }
          // 強制でなければ、かつキャッシュが新しければ RPC を飛ばさない
          if (Date.now() - cached.at < READ_WATERMARK_TTL_MS && !opts?.force) return;
        }

        // 再読み込み直後は保存済みの履歴に既読が無いので、追跡の期限（グループは 15 分）を
        // 過ぎた発言でも、そのチャットを開いて最初の一回は取得する。
        if (!needsPoll && readReceiptCheckedChats.has(chatKey) && !opts?.force) return;

        // サーバーは先頭の 100 件しか見ないので、新しい順に送る。
        const myIds = [...myMessages]
          .sort((left, right) => right.createdAt - left.createdAt)
          .slice(0, 100)
          .map((message) => message.id);
        const res = await api.line.getMessageReadRange(accountId, chatId, myIds, {
          force: opts?.force === true,
        });
        if (get().accountId !== accountId || getReadReceiptGeneration() !== generation) return;
        if (!res.ok || !res.receipts) return;
        readReceiptCheckedChats.add(chatKey);

        // メッセージごとの既読も反映する。ウォーターマークが返らない場合（グループの
        // 既読スナップショットだけで判定された場合など）でも既読数を戻す。既読は減らさない。
        const receipts = res.receipts;
        set((st) => ({
          messages: st.messages.map((message) => {
            if (message.chatId !== chatId || message.authorId !== "me") return message;
            const receipt = receipts[message.id];
            if (!receipt) return message;
            const readBy = [...new Set([...(message.readBy ?? []), ...(receipt.readBy ?? [])])];
            const readCount = Math.max(
              message.readCount ?? 0,
              receipt.readCount ?? 0,
              readBy.length,
            );
            const read = message.read || receipt.seen === true || readCount > 0;
            if (
              read === message.read &&
              readCount === (message.readCount ?? 0) &&
              readBy.length === (message.readBy?.length ?? 0)
            )
              return message;
            return {
              ...message,
              read,
              ...(read ? { status: "read" as const } : {}),
              ...(chatId.startsWith("u") ? {} : { readBy, readCount }),
            };
          }),
        }));

        const watermark = mergeReadWatermarks(get().readWatermarks[chatKey], res);
        set((st) => ({
          readWatermarks: Object.fromEntries(
            Object.entries({
              ...st.readWatermarks,
              [chatKey]: { ...watermark, at: Date.now() },
            })
              .sort(([, left], [, right]) => right.at - left.at)
              .slice(0, MAX_CACHED_READ_CHATS),
          ),
        }));

        // 既読者 MID のプロフィールを事前取得（メンバー一覧を開かなくても名前表示）
        const allReaderMids = new Set<string>();
        for (const item of watermark.memberWatermarks ?? []) allReaderMids.add(item.mid);
        const memberMidSet = new Set(
          get()
            .chats.find((chat) => chat.id === chatId)
            ?.members?.map((member) => member.id) ?? [],
        );
        const readersNeedFetch: string[] = [];
        for (const mid of allReaderMids) {
          const contactKey = accountChatKey(accountId, mid);
          if (contactFetched.has(contactKey)) continue;
          if (memberMidSet.has(mid)) continue;
          contactFetched.add(contactKey);
          readersNeedFetch.push(mid);
        }
        if (readersNeedFetch.length > 0) {
          void api.line.warmCache(accountId, readersNeedFetch).then((warmRes) => {
            if (
              get().accountId !== accountId ||
              getReadReceiptGeneration() !== generation ||
              !warmRes.ok
            )
              return;
            const profiles = warmRes.profiles;
            set((st) => {
              if (st.accountId !== accountId || getReadReceiptGeneration() !== generation)
                return st;
              return {
                chats: st.chats.map((c) => {
                  if (c.id !== chatId) return c;
                  const members = [...(c.members ?? [])];
                  for (const mid of readersNeedFetch) {
                    const profile = profiles[mid];
                    if (!profile) continue;
                    const name = profile.displayName;
                    const avatarUrl = profile.thumbnailUrl;
                    const i = members.findIndex((x) => x.id === mid);
                    if (i >= 0) {
                      members[i] = {
                        ...members[i]!,
                        name: name && !looksLikeMid(name) ? name : members[i]!.name,
                        avatarUrl: avatarUrl || members[i]!.avatarUrl,
                      };
                    } else {
                      members.push(mapMember(mid, name, avatarUrl));
                    }
                  }
                  return { ...c, members };
                }),
              };
            });
          });
        }

        // 直前に反映したキャッシュ/応答レシートの既読者を巻き戻さないよう、
        // 更新済みの最新ストア状態へ適用する（chatMessages は更新前のスナップショット）。
        const patched = applyReadWatermarkLocal(
          get().messages.filter((m) => m.chatId === chatId),
          get().self.mid,
          watermark,
          opts?.force === true,
        );
        if (patched) {
          set((st) => ({
            messages: st.messages.map((message) => {
              const patch = message.chatId === chatId ? patched.get(message.id) : undefined;
              return patch ? { ...message, ...patch } : message;
            }),
          }));
        }
      })();

      readReceiptInflight.set(chatKey, task);
      const clearInflight = () => {
        if (readReceiptInflight.get(chatKey) === task) {
          readReceiptInflight.delete(chatKey);
        }
      };
      void task.then(clearInflight, clearInflight);
      return task;
    },
  };
}
