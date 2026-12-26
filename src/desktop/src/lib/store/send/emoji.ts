/**
 * send/emoji.ts — LINE 絵文字送信。send.ts から移動（メソッド本体は変更なし）。
 */

import { api } from "../../../api/client.js";
import type { Message } from "../../store-types.js";
import {
  createPendingMessageId,
  scheduleMessageRefresh,
  sendFailureStatus,
} from "../messageUtils.js";
import { type DeliveryCriteria, snapshotKnownMessageIds } from "../deliveryMatch.js";
import type { State } from "../state.js";
import type { SendContext } from "./context.js";

export function createEmojiActions(ctx: SendContext): Pick<State, "sendLineEmoji"> {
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
    sendLineEmoji: async (chatId, packageId, sticonId) => {
      const { accountId, demoMode, blockedMids } = get();
      if (demoMode) {
        if (!packageId || !sticonId) return;
        set((st) => ({
          messages: [
            ...st.messages,
            {
              id: `demo_emoji_${Date.now()}`,
              chatId,
              authorId: "me",
              kind: "emoji",
              text: sticonId === "smile" ? "😊" : "✨",
              createdAt: Date.now(),
              status: "read",
              read: true,
              messageState: "normal",
            },
          ],
        }));
        get().showNotice("LINE絵文字をデモ送信しました");
        return;
      }
      if (!accountId || !packageId || !sticonId) return;
      if (chatId.startsWith("u") && blockedMids.includes(chatId)) return;

      // 到達確認用: 送信開始時点で既知の履歴 ID
      const knownIds = snapshotKnownMessageIds(get().messages, chatId);
      const tempId = createPendingMessageId("emoji");
      const optimistic: Message = {
        id: tempId,
        chatId,
        authorId: "me",
        kind: "text",
        text: "\uFFFC",
        sticons: [
          {
            productId: packageId,
            sticonId,
            S: 0,
            E: 1,
            alt: "emoji",
          },
        ],
        createdAt: Date.now(),
        status: "sending",
        read: false,
        messageState: "normal",
        retry: { kind: "emoji", packageId, sticonId },
      };
      set((st) => ({ messages: [...st.messages, optimistic] }));

      // 結果不明時に履歴で到着を確認するための照合条件（同じ sticon の自分の発言）
      const emojiCriteria: DeliveryCriteria = {
        type: "emoji",
        packageId,
        sticonId,
        sentAt: optimistic.createdAt,
        excludeIds: knownIds,
      };

      void (async () => {
        const doSend = (allowPlain: boolean) =>
          api.line.sendEmoji(accountId!, chatId, {
            packageId,
            sticonId,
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
          if (res.ok) {
            notifyPlainSent(res.e2ee);
            set((st) => ({
              messages: st.messages.map((m) =>
                m.id === tempId ? { ...m, status: "sent", e2ee: res.e2ee } : m,
              ),
            }));
            scheduleMessageRefresh(
              accountId,
              chatId,
              () => get().accountId === accountId,
              () => {
                void get().refreshMessages(chatId, { force: true });
              },
            );
          } else {
            if (handlePeerKeyChanged(accountId!, chatId, tempId, res)) return;
            const status = sendFailureStatus(res);
            set((st) => ({
              messages: st.messages.map((m) => (m.id === tempId ? { ...m, status } : m)),
            }));
            if (status === "uncertain") {
              void confirmDeliveryByHistory({
                accountId: accountId!,
                chatId,
                tempId,
                criteria: emojiCriteria,
              });
            }
          }
        } catch {
          if (get().accountId !== accountId) return;
          set((st) => ({
            messages: st.messages.map((m) => (m.id === tempId ? { ...m, status: "uncertain" } : m)),
          }));
          void confirmDeliveryByHistory({
            accountId: accountId!,
            chatId,
            tempId,
            criteria: emojiCriteria,
          });
        }
      })();
    },
  };
}
