/**
 * send/stickers.ts — スタンプ・コンビネーションスタンプ送信。send.ts から移動（メソッド本体は変更なし）。
 */

import { api } from "../../../api/client.js";
import { lineStickerUrl } from "../../../utils/lineMedia.js";
import { mapMessage } from "../../mappers.js";
import type { Message } from "../../store-types.js";
import {
  buildContactCache,
  combinationPlacementsFromItems,
  createPendingMessageId,
  persistCombinationStickerPreview,
  scheduleMessageRefresh,
  sendFailureStatus,
} from "../messageUtils.js";
import { type DeliveryCriteria, snapshotKnownMessageIds } from "../deliveryMatch.js";
import type { State } from "../state.js";
import type { SendContext } from "./context.js";

export function createStickerActions(
  ctx: SendContext,
): Pick<State, "sendSticker" | "sendCombinationSticker"> {
  const {
    set,
    get,
    handlePeerKeyChanged,
    plainConfirmedChats,
    plainConfirmReason,
    requestPlainConfirmation,
    markPlainDeclined,
    plainAutoFallbackEnabled,
    notifyPlainSent,
    confirmDeliveryByHistory,
  } = ctx;
  return {
    sendSticker: async (chatId, packageId, stickerId, isPremium?: boolean) => {
      const { accountId, demoMode, blockedMids } = get();
      if (demoMode) {
        if (!packageId || !stickerId) return;
        set((st) => ({
          messages: [
            ...st.messages,
            {
              id: `demo_sticker_${Date.now()}`,
              chatId,
              authorId: "me",
              kind: "sticker",
              sticker: `/demo/sticker-${stickerId}.svg`,
              altText: "デモスタンプ",
              createdAt: Date.now(),
              status: "read",
              read: true,
              messageState: "normal",
              retry: { kind: "sticker", packageId, stickerId, isPremium },
            },
          ],
        }));
        get().showNotice("デモスタンプ送信（外部通信なし）");
        return;
      }
      if (!accountId || !packageId || !stickerId) return;
      if (chatId.startsWith("u") && blockedMids.includes(chatId)) return;
      // 到達確認用: 送信開始時点で既知の履歴 ID
      const knownIds = snapshotKnownMessageIds(get().messages, chatId);
      const tempId = createPendingMessageId("sticker");
      const optimistic: Message = {
        id: tempId,
        chatId,
        authorId: "me",
        kind: "sticker",
        sticker: lineStickerUrl(stickerId),
        createdAt: Date.now(),
        status: "sending",
        read: false,
        messageState: "normal",
        retry: { kind: "sticker", packageId, stickerId, isPremium },
      };
      set((st) => ({ messages: [...st.messages, optimistic] }));

      // 結果不明時に履歴で到着を確認するための照合条件と、確定時の整形。
      // スタンプ ID は URL からの正確な抽出で比較する（部分一致はしない）。
      const stickerCriteria: DeliveryCriteria = {
        type: "sticker",
        stickerId,
        sentAt: optimistic.createdAt,
        excludeIds: knownIds,
      };
      const adjustConfirmedSticker = (m: Message): Message => ({
        ...m,
        kind: "sticker",
        sticker:
          m.sticker?.startsWith("http") || m.sticker?.startsWith("/api/")
            ? m.sticker
            : lineStickerUrl(stickerId),
      });

      void (async () => {
        const doSend = (allowPlain: boolean) =>
          api.line.sendSticker(accountId!, chatId, {
            packageId,
            stickerId,
            ...(isPremium ? { isPremium: true } : {}),
            ...(allowPlain ? { allowPlain: true } : {}),
          });
        try {
          let res = await doSend(plainConfirmedChats.has(chatId));
          if (get().accountId !== accountId) return;
          // fail-closed 409: 平文フォールバックには確認が必要。設定がオンなら確認なしで自動フォールバックする。
          const confirmReason = plainConfirmReason(res);
          if (!res.ok && confirmReason !== undefined) {
            if (!plainAutoFallbackEnabled() && !requestPlainConfirmation(chatId, confirmReason)) {
              markPlainDeclined(tempId);
              return;
            }
            res = await doSend(true);
            if (get().accountId !== accountId) return;
          }
          if (!res.ok) {
            if (handlePeerKeyChanged(accountId!, chatId, tempId, res)) return;
            const status = sendFailureStatus(res);
            set((st) => ({
              messages: st.messages.map((m) =>
                m.id === tempId
                  ? {
                      ...m,
                      status,
                      ...(status === "uncertain"
                        ? {
                            deliveryError:
                              "送信結果を確認できません。トーク履歴を確認してください。",
                          }
                        : {}),
                    }
                  : m,
              ),
            }));
            if (status === "uncertain") {
              void confirmDeliveryByHistory({
                accountId: accountId!,
                chatId,
                tempId,
                criteria: stickerCriteria,
                adjust: adjustConfirmedSticker,
              });
            }
            return;
          }
          notifyPlainSent(res.e2ee);
          if (res.message) {
            const contactCache = buildContactCache(get().chats);
            const mapped = mapMessage(
              res.message,
              chatId,
              accountId!,
              contactCache,
              get().settings.mediaAutoSave ?? true,
            );
            const finalMsg: Message = {
              ...mapped,
              kind: "sticker",
              sticker:
                mapped.sticker?.startsWith("http") || mapped.sticker?.startsWith("/api/")
                  ? mapped.sticker
                  : lineStickerUrl(stickerId),
              e2ee: res.e2ee,
            };
            set((st) => ({
              messages: st.messages.map((m) => (m.id === tempId ? finalMsg : m)),
              chats: st.chats.map((c) =>
                c.id === chatId
                  ? {
                      ...c,
                      lastMessagePreview: "スタンプ",
                      lastMessageTime: Math.max(c.lastMessageTime ?? 0, finalMsg.createdAt),
                    }
                  : c,
              ),
            }));
          } else {
            set((st) => ({
              messages: st.messages.map((m) =>
                m.id === tempId ? { ...m, status: "sent", e2ee: res.e2ee } : m,
              ),
            }));
          }
          scheduleMessageRefresh(
            accountId,
            chatId,
            () => get().accountId === accountId,
            () => {
              void get().refreshMessages(chatId, { force: true });
            },
          );
        } catch {
          if (get().accountId !== accountId) return;
          set((st) => ({
            messages: st.messages.map((m) =>
              m.id === tempId
                ? {
                    ...m,
                    status: "uncertain",
                    deliveryError: "送信結果を確認できません。トーク履歴を確認してください。",
                  }
                : m,
            ),
          }));
          void confirmDeliveryByHistory({
            accountId: accountId!,
            chatId,
            tempId,
            criteria: stickerCriteria,
            adjust: adjustConfirmedSticker,
          });
        }
      })();
    },
    sendCombinationSticker: async (chatId, items) => {
      const { accountId, demoMode, blockedMids } = get();
      if (demoMode) {
        if (!items.length) return;
        set((st) => ({
          messages: [
            ...st.messages,
            {
              id: `demo_combo_${Date.now()}`,
              chatId,
              authorId: "me",
              kind: "sticker",
              sticker: "/demo/sticker-ok.svg",
              altText: "組み合わせスタンプ",
              createdAt: Date.now(),
              status: "read",
              read: true,
              messageState: "normal",
            },
          ],
        }));
        get().showNotice("組み合わせスタンプをデモ送信しました");
        return;
      }
      if (!accountId || !items.length) return;
      if (chatId.startsWith("u") && blockedMids.includes(chatId)) return;
      const placements = combinationPlacementsFromItems(items);
      const tempId = createPendingMessageId("combo");
      const optimistic: Message = {
        id: tempId,
        chatId,
        authorId: "me",
        kind: "sticker",
        sticker: lineStickerUrl(items[0]!.stickerId),
        createdAt: Date.now(),
        status: "sending",
        read: false,
        messageState: "normal",
        retry: { kind: "combinationSticker", items: items.map((item) => ({ ...item })) },
      };
      set((st) => ({ messages: [...st.messages, optimistic] }));

      void (async () => {
        const doSend = (allowPlain: boolean) =>
          api.line.sendCombinationSticker(
            accountId!,
            chatId,
            items,
            allowPlain ? { allowPlain: true } : undefined,
          );
        try {
          let res = await doSend(plainConfirmedChats.has(chatId));
          if (get().accountId !== accountId) return;
          // fail-closed 409: 平文フォールバックには確認が必要。設定がオンなら確認なしで自動フォールバックする。
          const confirmReason = plainConfirmReason(res);
          if (!res.ok && confirmReason !== undefined) {
            if (!plainAutoFallbackEnabled() && !requestPlainConfirmation(chatId, confirmReason)) {
              markPlainDeclined(tempId);
              return;
            }
            res = await doSend(true);
            if (get().accountId !== accountId) return;
          }
          if (!res.ok) {
            if (handlePeerKeyChanged(accountId!, chatId, tempId, res)) return;
            set((st) => ({
              messages: st.messages.map((m) =>
                m.id === tempId ? { ...m, status: sendFailureStatus(res) } : m,
              ),
            }));
            return;
          }
          notifyPlainSent(res.e2ee);
          if (res.message) {
            const contactCache = buildContactCache(get().chats);
            const mapped = mapMessage(
              res.message,
              chatId,
              accountId!,
              contactCache,
              get().settings.mediaAutoSave ?? true,
            );
            // 履歴表示は CSSTKID / メッセージID のどちらでもプレビューを引けるよう両方保存
            const preview = await persistCombinationStickerPreview(
              accountId!,
              res.message,
              placements,
            );
            if (get().accountId !== accountId) return;
            const finalMsg: Message = {
              ...mapped,
              kind: "sticker",
              sticker: preview || mapped.sticker || "🧩",
              e2ee: res.e2ee,
            };
            set((st) => ({
              messages: st.messages.map((m) => (m.id === tempId ? finalMsg : m)),
              chats: st.chats.map((c) =>
                c.id === chatId
                  ? {
                      ...c,
                      lastMessagePreview: "スタンプ",
                      lastMessageTime: Math.max(c.lastMessageTime ?? 0, finalMsg.createdAt),
                    }
                  : c,
              ),
            }));
          } else {
            set((st) => ({
              messages: st.messages.map((m) =>
                m.id === tempId ? { ...m, status: "sent", e2ee: res.e2ee } : m,
              ),
            }));
          }
          scheduleMessageRefresh(
            accountId,
            chatId,
            () => get().accountId === accountId,
            () => {
              void get().refreshMessages(chatId, { force: true });
            },
          );
        } catch {
          if (get().accountId !== accountId) return;
          set((st) => ({
            messages: st.messages.map((m) => (m.id === tempId ? { ...m, status: "uncertain" } : m)),
          }));
        }
      })();
    },
  };
}
