/**
 * send/manage.ts — 取り消し・編集・原文表示・再送。send.ts から移動（メソッド本体は変更なし）。
 */

import { api } from "../../../api/client.js";
import { mapMessage } from "../../mappers.js";
import type { Message, MessageState } from "../../store-types.js";
import {
  buildContactCache,
  combinationPlacementsFromItems,
  messagePreview,
  persistCombinationStickerPreview,
  sendFailureStatus,
  snapshotFromMessage,
} from "../messageUtils.js";
import {
  type Message as LineMessage,
  type PeerKeyChangeInfo,
  canUnsendMessage,
} from "@vyline/types";
import type { State } from "../state.js";
import type { SendContext } from "./context.js";

export function createManageActions(
  ctx: SendContext,
): Pick<State, "revokeMessage" | "editMessage" | "toggleShowOriginal" | "retryMessage"> {
  const {
    set,
    get,
    handlePeerKeyChanged,
    plainConfirmedChats,
    plainConfirmReason,
    requestPlainConfirmation,
    plainAutoFallbackEnabled,
    notifyPlainSent,
  } = ctx;
  return {
    revokeMessage: async (id) => {
      const { accountId, activeChatId, demoMode } = get();
      if (!accountId && !demoMode) return;
      const msg = get().messages.find((m) => m.id === id);
      // 未送信・失敗・送信中のメッセージはサーバ側に取消対象がない。
      if (!msg || (msg.status !== "sent" && msg.status !== "read") || id.startsWith("pending_")) {
        get().showNotice(
          msg?.status === "failed"
            ? "送信失敗のメッセージは取り消せません。再送してください"
            : "送信が完了してから取り消しできます",
        );
        return;
      }
      if (msg.messageState.startsWith("revoked") || msg.revokedSnapshot) {
        get().showNotice("一度取り消したメッセージは再度取り消せません");
        return;
      }
      const isPremium = Boolean(get().self.premium?.active);
      if (!demoMode && !canUnsendMessage(msg.createdAt, isPremium)) {
        get().showNotice(
          isPremium
            ? "送信取り消しできません（LYPプレミアムは送信後7日以内です）"
            : "送信取り消しできません（通常は送信後1時間以内です）",
        );
        return;
      }
      const prevState = msg.messageState ?? "normal";
      const historyEntry = {
        state: prevState,
        text: msg.text ?? null,
        contentType: msg.kind,
        updatedTime: Date.now(),
      };
      set((st) => ({
        messages: st.messages.map((m) =>
          m.id === id
            ? {
                ...m,
                history: [...(m.history ?? []), historyEntry],
                revokedSnapshot: m.revokedSnapshot ?? snapshotFromMessage(m),
                messageState: "revoked-by-self" as MessageState,
                text: undefined,
              }
            : m,
        ),
      }));
      if (demoMode) {
        get().showNotice("メッセージをデモ取り消ししました");
        return;
      }
      let errText = "";
      try {
        const res = await api.line.unsendMessage(accountId!, id);
        if (get().accountId !== accountId) return;
        if (!res.ok) throw new Error(res.error || "取り消しに失敗しました");
      } catch (err) {
        if (get().accountId !== accountId) return;
        set((st) => ({
          messages: st.messages.map((m) =>
            m.id === id && m.messageState === "revoked-by-self" ? msg : m,
          ),
        }));
        errText = err instanceof Error ? err.message : String(err);
        if (
          errText.includes("MESSAGE_NOT_DESTRUCTIBLE") ||
          errText.includes("message too old") ||
          errText.includes("too old")
        ) {
          get().showNotice("送信取り消しできません（送信取り消し可能な時間を過ぎています）");
        } else {
          get().showNotice(errText || "取り消しに失敗しました");
        }
        return;
      }
      if (get().accountId !== accountId) return;
      const currentChatId = get().activeChatId ?? activeChatId;
      if (currentChatId) await get().refreshMessages(currentChatId, { force: true });
    },
    editMessage: async (id, newText) => {
      const { accountId, activeChatId, demoMode } = get();
      if (!accountId && !demoMode) return;
      // 送信中の楽観メッセージは編集できない
      const msg = get().messages.find((m) => m.id === id);
      if (!msg || msg.status === "sending" || id.startsWith("pending_")) {
        window.alert("送信が完了してから編集できます");
        return;
      }
      const prevText = msg.text ?? "";
      if (prevText === newText.trim()) return;

      // 楽観的にローカルメッセージを更新
      set((st) => ({
        messages: st.messages.map((m) =>
          m.id === id
            ? {
                ...m,
                text: newText,
                edited: true,
                editedAt: Date.now(),
                originalText: m.originalText ?? prevText,
                showOriginal: false,
              }
            : m,
        ),
      }));

      if (demoMode) {
        get().showNotice("メッセージをデモ編集しました");
        return;
      }

      try {
        const res = await api.line.editMessage(accountId!, msg.chatId, id, newText);
        if (get().accountId !== accountId) return;
        if (res.ok) {
          get().showNotice("メッセージを編集しました");
          const currentChatId = get().activeChatId ?? activeChatId;
          if (currentChatId) await get().refreshMessages(currentChatId, { force: true });
        } else {
          // 失敗時はロールバック
          set((st) => ({
            messages: st.messages.map((m) =>
              m.id === id ? { ...m, text: prevText, edited: msg.edited } : m,
            ),
          }));
          window.alert(res.error ?? "メッセージの編集に失敗しました");
        }
      } catch (err) {
        if (get().accountId !== accountId) return;
        // 失敗時はロールバック
        set((st) => ({
          messages: st.messages.map((m) =>
            m.id === id ? { ...m, text: prevText, edited: msg.edited } : m,
          ),
        }));
        window.alert(`メッセージの編集に失敗しました: ${String(err)}`);
      }
    },
    toggleShowOriginal: (id) =>
      set((st) => ({
        messages: st.messages.map((m) =>
          m.id === id ? { ...m, showOriginal: !m.showOriginal } : m,
        ),
      })),
    retryMessage: async (id) => {
      const accountId = get().accountId;
      const msg = get().messages.find((m) => m.id === id);
      if (
        !accountId ||
        !msg ||
        (msg.status !== "failed" && msg.status !== "uncertain") ||
        msg.messageState.startsWith("revoked") ||
        !msg.retry
      )
        return;
      const chatId = msg.chatId;
      const intent = msg.retry;
      set((st) => ({
        messages: st.messages.map((m) => (m.id === id ? { ...m, status: "sending" } : m)),
      }));
      const markFailed = (status: Message["status"] = "failed") => {
        if (get().accountId !== accountId) return;
        set((st) => ({
          messages: st.messages.map((m) => (m.id === id ? { ...m, status } : m)),
        }));
      };
      try {
        // 意図に応じた送信を 1 回行い、結果をまとめて返す。
        const doSend = async (allowPlain: boolean) => {
          let ok = false;
          let failureStatus: Message["status"] = "failed";
          let confirmed: LineMessage | null = null;
          let peerKeyChange: PeerKeyChangeInfo | undefined;
          let plainE2ee: boolean | undefined;
          let confirmReason: string | undefined;
          const capturePeerKeyChange = (res: {
            ok: boolean;
            code?: string;
            peerKeyChange?: PeerKeyChangeInfo;
          }) => {
            if (res.code === "E2EE_PEER_KEY_CHANGED" && res.peerKeyChange) {
              peerKeyChange = res.peerKeyChange;
            }
          };
          const noteResult = (res: { ok: boolean; e2ee?: boolean }) => {
            if (res.ok) {
              plainE2ee = res.e2ee;
            } else {
              const r = plainConfirmReason(res);
              if (r !== undefined) confirmReason = r;
            }
          };
          if (intent.kind === "text") {
            const res = await api.line.sendMessage(accountId, chatId, intent.text, {
              relatedMessageId: intent.relatedMessageId,
              contentMetadata: intent.contentMetadata,
              ...(allowPlain ? { allowPlain: true } : {}),
            });
            ok = res.ok;
            if (!res.ok) failureStatus = sendFailureStatus(res);
            capturePeerKeyChange(res);
            confirmed = res.ok ? (res.message ?? null) : null;
            noteResult(res);
          } else if (intent.kind === "sticker") {
            const res = await api.line.sendSticker(accountId, chatId, {
              packageId: intent.packageId,
              stickerId: intent.stickerId,
              isPremium: intent.isPremium,
              ...(allowPlain ? { allowPlain: true } : {}),
            });
            ok = res.ok;
            if (!res.ok) failureStatus = sendFailureStatus(res);
            capturePeerKeyChange(res);
            confirmed = res.ok ? (res.message ?? null) : null;
            noteResult(res);
          } else if (intent.kind === "emoji") {
            const res = await api.line.sendEmoji(accountId, chatId, {
              packageId: intent.packageId,
              sticonId: intent.sticonId,
              ...(allowPlain ? { allowPlain: true } : {}),
            });
            ok = res.ok;
            if (!res.ok) failureStatus = sendFailureStatus(res);
            capturePeerKeyChange(res);
            noteResult(res);
          } else if (intent.kind === "combinationSticker") {
            const res = await api.line.sendCombinationSticker(
              accountId,
              chatId,
              intent.items,
              allowPlain ? { allowPlain: true } : undefined,
            );
            ok = res.ok;
            if (!res.ok) failureStatus = sendFailureStatus(res);
            capturePeerKeyChange(res);
            confirmed = res.ok ? (res.message ?? null) : null;
            noteResult(res);
          }
          return { ok, failureStatus, confirmed, peerKeyChange, plainE2ee, confirmReason };
        };
        // fail-closed 409: 平文フォールバックには確認が必要。設定がオンなら確認なしで自動フォールバックする。
        let result = await doSend(plainConfirmedChats.has(chatId));
        if (get().accountId !== accountId) return;
        if (!result.ok && result.confirmReason !== undefined) {
          if (
            !plainAutoFallbackEnabled() &&
            !requestPlainConfirmation(chatId, result.confirmReason)
          ) {
            markFailed(result.failureStatus);
            get().showNotice("暗号化できなかったため送信しませんでした");
            return;
          }
          result = await doSend(true);
          if (get().accountId !== accountId) return;
        }
        const { ok, failureStatus, confirmed, peerKeyChange, plainE2ee } = result;
        if (ok && confirmed && intent.kind === "combinationSticker") {
          // 再送でも送信時と同じくローカルプレビューを保存（mapMessage が CSSTKID/メッセージIDで引ける）
          await persistCombinationStickerPreview(
            accountId,
            confirmed,
            combinationPlacementsFromItems(intent.items),
          );
          if (get().accountId !== accountId) return;
        }
        if (!ok) {
          if (
            peerKeyChange &&
            handlePeerKeyChanged(accountId, chatId, id, {
              code: "E2EE_PEER_KEY_CHANGED",
              peerKeyChange,
            })
          ) {
            return;
          }
          markFailed(failureStatus);
          return;
        }
        notifyPlainSent(plainE2ee);
        if (confirmed) {
          const contactCache = buildContactCache(get().chats);
          const mapped = mapMessage(
            confirmed,
            chatId,
            accountId,
            contactCache,
            get().settings.mediaAutoSave ?? true,
          );
          // 重い refreshMessages(force) は同期を止め得るため、確認済みメッセージで直接反映
          set((st) => ({
            messages: st.messages.map((m) =>
              m.id === id ? { ...m, ...mapped, id: mapped.id, e2ee: plainE2ee } : m,
            ),
            chats: st.chats.map((c) =>
              c.id === chatId
                ? {
                    ...c,
                    lastMessagePreview: messagePreview(mapped),
                    lastMessageTime: Math.max(c.lastMessageTime ?? 0, mapped.createdAt),
                  }
                : c,
            ),
          }));
        } else {
          set((st) => ({
            messages: st.messages.map((m) =>
              m.id === id ? { ...m, status: "sent", e2ee: plainE2ee } : m,
            ),
          }));
        }
      } catch {
        markFailed("uncertain");
      }
    },
  };
}
