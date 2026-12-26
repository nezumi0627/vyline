/**
 * send/text.ts — テキスト送信。send.ts から移動（メソッド本体は変更なし）。
 */

import { api } from "../../../api/client.js";
import { parseMentions } from "../../../utils/mention.js";
import { mapMessage } from "../../mappers.js";
import type { Message } from "../../store-types.js";
import {
  buildContactCache,
  createPendingMessageId,
  messagePreview,
  scheduleMessageRefresh,
  sendFailureStatus,
} from "../messageUtils.js";
import { type DeliveryCriteria, snapshotKnownMessageIds } from "../deliveryMatch.js";
import { accountDraftKey } from "../runtime.js";
import type { State } from "../state.js";
import type { SendContext } from "./context.js";

export function createTextActions(ctx: SendContext): Pick<State, "sendMessage"> {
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
    sendMessage: async (chatId, text, opts) => {
      const { accountId, demoMode, replyToId, blockedMids } = get();
      if (demoMode) {
        const trimmed = text;
        if (!trimmed.trim() && !trimmed.includes("\uFFFC")) return;
        const message: Message = {
          id: `demo_${Date.now()}`,
          chatId,
          authorId: "me",
          kind: "text",
          text: trimmed,
          createdAt: Date.now(),
          status: "read",
          read: true,
          messageState: "normal",
          replyToId: replyToId ?? undefined,
        };
        set((st) => ({
          messages: [...st.messages, message],
          drafts: { ...st.drafts, [accountDraftKey(st.accountId, chatId)]: "" },
          replyToId: null,
        }));
        get().showNotice("デモ送信（外部通信なし）");
        return;
      }
      if (!accountId || (!text.trim() && !text.includes("\uFFFC"))) return;
      // ブロック中の友だちには送信しない（DM の chatId は相手 MID）
      if (chatId.startsWith("u") && blockedMids.includes(chatId)) return;
      const trimmed = text; // 文中 sticon の前後空白を落とさない
      const relatedMessageId = replyToId ?? undefined;
      // 到達確認用: 送信開始時点で既知の履歴 ID（これらは今回の到達分ではない）
      const knownIds = snapshotKnownMessageIds(get().messages, chatId);
      const tempId = createPendingMessageId();
      let optimisticSticons: import("../../../utils/lineSticon.js").SticonResource[] | undefined;
      let optimisticMentions: import("../../../utils/mention.js").MentionInfo[] | undefined;
      try {
        const replace = opts?.contentMetadata?.REPLACE;
        if (replace) {
          const parsed = JSON.parse(replace) as {
            sticon?: { resources?: import("../../../utils/lineSticon.js").SticonResource[] };
          };
          optimisticSticons = parsed.sticon?.resources;
        }
        optimisticMentions = parseMentions(opts?.contentMetadata as Record<string, string> | null);
      } catch {
        /* ignore */
      }
      const optimistic: Message = {
        id: tempId,
        chatId,
        authorId: "me",
        kind: "text",
        text: trimmed,
        createdAt: Date.now(),
        status: "sending",
        read: false,
        messageState: "normal",
        replyToId: relatedMessageId,
        retry: {
          kind: "text",
          text: trimmed,
          relatedMessageId,
          contentMetadata: opts?.contentMetadata,
        },
        ...(optimisticSticons?.length ? { sticons: optimisticSticons } : {}),
        ...(optimisticMentions?.length ? { mentions: optimisticMentions } : {}),
      };
      set((st) => ({
        messages: [...st.messages, optimistic],
        drafts: { ...st.drafts, [accountDraftKey(st.accountId, chatId)]: "" },
        replyToId: null,
      }));

      // 結果不明時に履歴で到着を確認するための照合条件。
      // 送信開始前から存在した履歴は候補から外し、別送信の履歴で誤確定しない。
      const textCriteria: DeliveryCriteria = {
        type: "text",
        text: trimmed,
        // LINE 絵文字は本文が同じ置換文字になるため、識別情報も渡して
        // 別の絵文字の履歴で誤確定しないようにする（#502 レビュー対応）。
        sticons: optimisticSticons,
        relatedMessageId,
        sentAt: optimistic.createdAt,
        excludeIds: knownIds,
      };

      void (async () => {
        let res: Awaited<ReturnType<typeof api.line.sendMessage>>;
        const doSend = (allowPlain: boolean) =>
          api.line.sendMessage(accountId!, chatId, trimmed, {
            relatedMessageId,
            contentMetadata: opts?.contentMetadata,
            mute: opts?.mute,
            ...(allowPlain ? { allowPlain: true } : {}),
          });
        try {
          res = await doSend(plainConfirmedChats.has(chatId));
          if (get().accountId !== accountId) return;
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
            criteria: textCriteria,
          });
          return;
        }
        if (get().accountId !== accountId) return;
        // fail-closed 409: 平文フォールバックには確認が必要。設定がオンなら確認なしで自動フォールバックする。
        const confirmReason = plainConfirmReason(res);
        if (!res.ok && confirmReason !== undefined) {
          if (!plainAutoFallbackEnabled() && !requestPlainConfirmation(chatId, confirmReason)) {
            markPlainDeclined(tempId);
            return;
          }
          try {
            res = await doSend(true);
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
              criteria: textCriteria,
            });
            return;
          }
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
                    deliveryError:
                      status === "uncertain"
                        ? "送信結果を確認できません。トーク履歴を確認してください。"
                        : res.error || "送信に失敗しました。通信状態を確認してください。",
                  }
                : m,
            ),
          }));
          if (status === "uncertain") {
            void confirmDeliveryByHistory({
              accountId: accountId!,
              chatId,
              tempId,
              criteria: textCriteria,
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
          // e2ee: false のときバブルに「暗号化なし」マーカーを出す（履歴リフレッシュで消える）
          const finalMsg: Message = { ...mapped, e2ee: res.e2ee };
          set((st) => ({
            messages: st.messages.map((m) => (m.id === tempId ? finalMsg : m)),
            chats: st.chats.map((c) =>
              c.id === chatId
                ? {
                    ...c,
                    lastMessagePreview: messagePreview(finalMsg),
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
      })();
    },
  };
}
