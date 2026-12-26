/**
 * send/media.ts — 画像・音声送信。send.ts から移動（メソッド本体は変更なし）。
 */

import { api } from "../../../api/client.js";
import { compressImageFile } from "../../../utils/compressImage.js";
import type { Message } from "../../store-types.js";
import {
  createPendingMessageId,
  scheduleMessageRefresh,
  sendFailureStatus,
} from "../messageUtils.js";
import type { State } from "../state.js";
import type { SendContext } from "./context.js";

export function createMediaActions(ctx: SendContext): Pick<State, "sendImageFile" | "sendAudio"> {
  const {
    set,
    get,
    plainConfirmedChats,
    plainConfirmReason,
    requestPlainConfirmation,
    plainAutoFallbackEnabled,
    notifyPlainSent,
  } = ctx;
  return {
    sendImageFile: async (chatId, file) => {
      const { accountId, demoMode, blockedMids } = get();
      if (demoMode) {
        const isVideo = file.type.startsWith("video/");
        const localUrl = URL.createObjectURL(file);
        set((st) => ({
          messages: [
            ...st.messages,
            {
              id: `demo_media_${Date.now()}`,
              chatId,
              authorId: "me",
              kind: isVideo ? "video" : "image",
              imageSrc: localUrl,
              createdAt: Date.now(),
              status: "read",
              read: true,
              messageState: "normal",
            },
          ],
        }));
        get().showNotice(`${isVideo ? "動画" : "画像"}をデモ送信しました`);
        return;
      }
      if (!accountId) return;
      if (chatId.startsWith("u") && blockedMids.includes(chatId)) return;
      const isVideo = file.type.startsWith("video/");
      const tempId = createPendingMessageId(isVideo ? "video" : "image");
      const localUrl = URL.createObjectURL(file);
      const optimistic: Message = {
        id: tempId,
        chatId,
        authorId: "me",
        kind: isVideo ? "video" : "image",
        imageSrc: localUrl,
        createdAt: Date.now(),
        status: "sending",
        read: false,
        messageState: "normal",
      };
      set((st) => ({ messages: [...st.messages, optimistic] }));
      let uploadStarted = false;
      try {
        const highQuality = get().settings.highQualityImages;
        const { blob, mime } = highQuality
          ? { blob: file, mime: file.type || "application/octet-stream" }
          : await compressImageFile(file);
        if (blob.size > 11_000_000) {
          window.alert(
            blob === file
              ? "ファイルが大きすぎます（11MB まで）"
              : "画像が大きすぎます（圧縮後も 11MB 超）",
          );
          set((st) => ({ messages: st.messages.filter((m) => m.id !== tempId) }));
          return;
        }
        const buf = await blob.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = "";
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
          binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
        }
        const dataBase64 = btoa(binary);
        uploadStarted = true;
        const filename =
          !isVideo && mime === "image/jpeg" && blob !== file
            ? `${(file.name || "image").replace(/\.[^.]+$/, "")}.jpg`
            : file.name || (isVideo ? "video.mp4" : "image.jpg");
        const doSend = (allowPlain: boolean) =>
          api.line.sendMedia(accountId!, chatId, dataBase64, {
            mimeType: mime,
            filename,
            mediaType: isVideo ? "video" : "image",
            ...(allowPlain ? { allowPlain: true } : {}),
          });
        let res = await doSend(plainConfirmedChats.has(chatId));
        if (get().accountId !== accountId) return;
        // fail-closed 409: 平文フォールバックには確認が必要。設定がオンなら確認なしで自動フォールバックする。
        const confirmReason = plainConfirmReason(res);
        if (!res.ok && confirmReason !== undefined) {
          if (!plainAutoFallbackEnabled() && !requestPlainConfirmation(chatId, confirmReason)) {
            set((st) => ({ messages: st.messages.filter((m) => m.id !== tempId) }));
            get().showNotice("暗号化できなかったため送信しませんでした");
            return;
          }
          res = await doSend(true);
          if (get().accountId !== accountId) return;
        }
        if (res.ok) {
          notifyPlainSent(res.e2ee);
          scheduleMessageRefresh(
            accountId,
            chatId,
            () => get().accountId === accountId,
            () => {
              void get().refreshMessages(chatId, { force: true });
            },
          );
        } else {
          set((st) => ({
            messages:
              sendFailureStatus(res) === "uncertain"
                ? st.messages.map((m) => (m.id === tempId ? { ...m, status: "uncertain" } : m))
                : st.messages.filter((m) => m.id !== tempId),
          }));
        }
      } catch {
        if (get().accountId !== accountId) return;
        set((st) => ({
          messages: uploadStarted
            ? st.messages.map((m) => (m.id === tempId ? { ...m, status: "uncertain" } : m))
            : st.messages.filter((m) => m.id !== tempId),
        }));
      } finally {
        // 送信完了後にローカルURLを解放（60s 後でも安全な間隔）
        setTimeout(() => URL.revokeObjectURL(localUrl), 60_000);
      }
    },
    sendAudio: async (chatId, seconds, blob) => {
      const { accountId, demoMode, blockedMids } = get();
      if (demoMode) {
        const localUrl = URL.createObjectURL(blob);
        set((st) => ({
          messages: [
            ...st.messages,
            {
              id: `demo_audio_${Date.now()}`,
              chatId,
              authorId: "me",
              kind: "audio",
              audioSrc: localUrl,
              audioSeconds: Math.max(1, seconds),
              createdAt: Date.now(),
              status: "read",
              read: true,
              messageState: "normal",
            },
          ],
        }));
        get().showNotice("音声メッセージをデモ送信しました");
        return;
      }
      if (!accountId || !blob || blob.size === 0) return;
      if (chatId.startsWith("u") && blockedMids.includes(chatId)) return;
      void (async () => {
        let requestStarted = false;
        try {
          const buf = await blob.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let binary = "";
          const chunk = 0x8000;
          for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
          }
          const dataBase64 = btoa(binary);
          const mime = blob.type || "audio/webm";
          const ext = mime.includes("ogg") ? "ogg" : mime.includes("mp4") ? "m4a" : "webm";
          requestStarted = true;
          const doSend = (allowPlain: boolean) =>
            api.line.sendMedia(accountId!, chatId, dataBase64, {
              mimeType: mime,
              filename: `voice-${seconds}s.${ext}`,
              mediaType: "audio",
              ...(allowPlain ? { allowPlain: true } : {}),
            });
          let res = await doSend(plainConfirmedChats.has(chatId));
          if (get().accountId !== accountId) return;
          // fail-closed 409: 平文フォールバックには確認が必要。設定がオンなら確認なしで自動フォールバックする。
          const confirmReason = plainConfirmReason(res);
          if (!res.ok && confirmReason !== undefined) {
            if (!plainAutoFallbackEnabled() && !requestPlainConfirmation(chatId, confirmReason)) {
              window.alert("暗号化できなかったため送信しませんでした");
              return;
            }
            res = await doSend(true);
            if (get().accountId !== accountId) return;
          }
          if (!res.ok) {
            window.alert(
              sendFailureStatus(res) === "uncertain"
                ? "音声メッセージの送信結果を確認できません。トーク履歴を更新して確認してください。"
                : (res.error ?? "音声メッセージの送信に失敗しました"),
            );
            return;
          }
          notifyPlainSent(res.e2ee);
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
          window.alert(
            requestStarted
              ? "音声メッセージの送信結果を確認できません。トーク履歴を更新して確認してください。"
              : "音声メッセージを送信する前の準備に失敗しました。",
          );
        }
      })();
    },
  };
}
