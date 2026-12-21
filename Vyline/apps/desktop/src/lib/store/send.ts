/**
 * 送信・編集・取り消し・再送 のスライス。
 */

import type { State, StoreGet, StoreSet } from "./state.js";
import { api } from "../../api/client.js";
import { compressImageFile } from "../../utils/compressImage.js";
import { lineStickerUrl } from "../../utils/lineMedia.js";
import { parseMentions } from "../../utils/mention.js";
import { mapMessage } from "../mappers.js";
import type { Message, MessageState } from "../store-types.js";
import {
  buildContactCache,
  combinationPlacementsFromItems,
  createPendingMessageId,
  messagePreview,
  persistCombinationStickerPreview,
  scheduleMessageRefresh,
  sendFailureStatus,
  snapshotFromMessage,
} from "./messageUtils.js";
import {
  pickDeliveryMatch,
  snapshotKnownMessageIds,
  type DeliveryCriteria,
} from "./deliveryMatch.js";
import { accountDraftKey } from "./runtime.js";
import {
  canUnsendMessage,
  type Message as LineMessage,
  type PeerKeyChangeInfo,
} from "@vyline/types";

export function createSendSlice(
  set: StoreSet,
  get: StoreGet,
): Pick<
  State,
  | "sendMessage"
  | "sendSticker"
  | "sendCombinationSticker"
  | "sendLineEmoji"
  | "sendImageFile"
  | "sendAudio"
  | "revokeMessage"
  | "editMessage"
  | "toggleShowOriginal"
  | "retryMessage"
  | "setPeerKeyChangePrompt"
  | "setPeerKeyChangeNotice"
> {
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  /**
   * E2EE_PEER_KEY_CHANGED (409) なら鍵変更ダイアログを出し、楽観メッセージを
   * 失敗扱いにする。送信は止まったまま (平文フォールバックなし) で、
   * ユーザーが新鍵を確認してから再送信する。true を返したら呼び出し側は
   * 通常の失敗処理をせずに return すること。
   */
  const handlePeerKeyChanged = (
    accountId: string,
    chatId: string,
    tempId: string,
    res: { code?: string; peerKeyChange?: PeerKeyChangeInfo },
  ): boolean => {
    const change = res.code === "E2EE_PEER_KEY_CHANGED" ? res.peerKeyChange : undefined;
    if (!change) return false;
    set((st) => ({
      peerKeyChangePrompt: {
        accountId,
        chatMid: chatId,
        messageId: tempId,
        mid: change.mid,
        oldKeyId: change.oldKeyId,
        newKeyId: change.newKeyId,
        oldFingerprint: change.oldFingerprint,
        newFingerprint: change.newFingerprint,
      },
      messages: st.messages.map((m) =>
        m.id === tempId
          ? {
              ...m,
              status: "failed",
              deliveryError: "相手の暗号化鍵が変わりました。内容を確認してから再送信してください。",
            }
          : m,
      ),
    }));
    return true;
  };

  /**
   * 平文送信の確認済みチャット（セッション内のみ。リロードで消える）。
   * backend は E2EE が使えないとき fail-closed で 409 を返すため、確認済みの
   * チャットでは allowPlain: true で再送する。
   */
  const plainConfirmedChats = new Set<string>();

  /** 409 確認要求の reason 別確認文言 */
  const plainConfirmReasonText = (reason?: string): string => {
    switch (reason) {
      case "peer-no-e2ee":
        return "この相手は暗号化（E2EE）に対応していません。暗号化なし（平文）で送信しますか？";
      case "server-disabled":
        return "このチャットはサーバー側で暗号化が無効になっています。暗号化なし（平文）で送信しますか？";
      case "multi-image":
        return "複数画像は暗号化なし（平文）で送信されます。このまま送信しますか？";
      default:
        return "暗号化に失敗しました。暗号化なし（平文）で送信しますか？";
    }
  };

  /** 409 確認要求なら reason を返す（それ以外は undefined） */
  const plainConfirmReason = (res: unknown): string | undefined => {
    if (!res || typeof res !== "object") return undefined;
    const r = res as { plainSendRequiresConfirmation?: unknown; reason?: unknown };
    if (r.plainSendRequiresConfirmation !== true) return undefined;
    return typeof r.reason === "string" ? r.reason : "encrypt-failed";
  };

  /** 平文送信の確認。確認済みチャットならダイアログなしで true。 */
  const requestPlainConfirmation = (chatId: string, reason?: string): boolean => {
    if (plainConfirmedChats.has(chatId)) return true;
    const ok = window.confirm(plainConfirmReasonText(reason));
    if (ok) plainConfirmedChats.add(chatId);
    return ok;
  };

  /** 確認キャンセル時: 楽観バブルを失敗にし、送信しなかった旨を知らせる */
  const markPlainDeclined = (tempId: string) => {
    set((st) => ({
      messages: st.messages.map((m) =>
        m.id === tempId
          ? {
              ...m,
              status: "failed",
              deliveryError: "暗号化できなかったため送信しませんでした",
            }
          : m,
      ),
    }));
    get().showNotice("暗号化できなかったため送信しませんでした");
  };

  /** 平文で送信された場合の通知（e2ee: false の応答時） */
  const notifyPlainSent = (e2ee: boolean | undefined) => {
    if (e2ee === false) get().showNotice("暗号化なし（平文）で送信しました");
  };

  /** 確定メッセージで楽観バブルを差し替え、チャット一覧のプレビューも更新する */
  const applyConfirmedMessage = (tempId: string, mapped: Message) => {
    set((st) => ({
      // 同じサーバー ID のメッセージが既に履歴側に載っている場合は重複させない
      messages: st.messages
        .filter((m) => m.id === tempId || m.id !== mapped.id)
        .map((m) => (m.id === tempId ? mapped : m)),
      chats: st.chats.map((c) =>
        c.id === mapped.chatId
          ? {
              ...c,
              lastMessagePreview: messagePreview(mapped),
              lastMessageTime: Math.max(c.lastMessageTime ?? 0, mapped.createdAt),
            }
          : c,
      ),
    }));
  };

  /**
   * 送信結果が不明（応答タイムアウト・切断）なとき、履歴に自分のメッセージが
   * 現れるかをポーリングして確認する。見つかれば楽観バブルを確定メッセージへ
   * 差し替える。見つからなければ何もせず、バブルは "uncertain" のまま残る
   * （手動の再送・履歴確認に委ねる）。
   *
   * 経路の使い分け（2026-12-07 の実測に基づく）:
   * - force fetch はサーバー側で getMessageBoxes + RPC(45s) + 復号まで走り、
   *   混雑時は 1 回 ~50s かかったうえタイムアウト時は古いキャッシュしか
   *   返らないため、毎回の主経路には使わない（数回に一度の保険に留める）。
   * - 主経路は local（サーバー保存済みなら即時）と delta（軽量 RPC・上限 12s）。
   *   サーバー側で送信が遅れて完了した場合も、保存された時点で local/delta
   *   のどちらかで拾える。
   * - 試行は間隔を広げながら約 2 分半まで続ける。サーバー側の送信 RPC は
   *   応答打ち切り後も最大 30s 継続し、さらに履歴への反映が遅れるため、
   *   短いホライズンでは「届いていたのに確認できなかった」が起きる。
   */
  const confirmDeliveryByHistory = async (args: {
    accountId: string;
    chatId: string;
    tempId: string;
    criteria: DeliveryCriteria;
    adjust?: (m: Message) => Message;
  }): Promise<void> => {
    const { accountId, chatId, tempId, criteria, adjust } = args;
    const delaysMs = [0, 5_000, 5_000, 10_000, 10_000, 15_000, 15_000, 20_000, 20_000, 25_000];
    const tryMessages = (raw: LineMessage[] | undefined): boolean => {
      if (!raw) return false;
      const contactCache = buildContactCache(get().chats);
      const mapped = raw.map((m) =>
        mapMessage(m, chatId, accountId, contactCache, get().settings.mediaAutoSave ?? true),
      );
      const hit = pickDeliveryMatch(mapped, criteria);
      if (!hit) return false;
      applyConfirmedMessage(tempId, adjust ? adjust(hit) : hit);
      return true;
    };
    for (let attempt = 0; attempt < delaysMs.length; attempt++) {
      if (delaysMs[attempt]! > 0) await sleep(delaysMs[attempt]!);
      if (get().accountId !== accountId) return;
      const bubble = get().messages.find((m) => m.id === tempId);
      if (!bubble || bubble.status !== "uncertain") return;
      // 1) ローカル保存分（RPC なし・即時）
      try {
        const res = await api.line.getPreviousMessagesV2WithRequest(accountId, chatId, 50, {
          local: true,
        });
        if (get().accountId !== accountId) return;
        if (res.ok && tryMessages(res.messages)) return;
      } catch {
        /* 次の経路へ */
      }
      // 2) delta（最後に確定しているメッセージ以降だけ・軽量）
      const confirmed = get().messages.filter(
        (m) => m.chatId === chatId && m.id && !m.id.startsWith("pending_"),
      );
      const afterId = confirmed.length > 0 ? confirmed[confirmed.length - 1]!.id : undefined;
      if (afterId) {
        try {
          const res = await api.line.getMessageDelta(accountId, chatId, afterId, 25);
          if (get().accountId !== accountId) return;
          if (res.ok && tryMessages(res.messages)) return;
        } catch {
          /* 次の経路へ */
        }
      }
      // 3) force fetch（重量・数回に一度の保険）
      if (attempt % 3 === 2) {
        try {
          const res = await api.line.getPreviousMessagesV2WithRequest(accountId, chatId, 50, {
            force: true,
          });
          if (get().accountId !== accountId) return;
          if (res.ok && tryMessages(res.messages)) return;
        } catch {
          /* 次の試行へ */
        }
      }
    }
  };

  return {
    setPeerKeyChangePrompt: (v) => set({ peerKeyChangePrompt: v }),
    setPeerKeyChangeNotice: (v) => set({ peerKeyChangeNotice: v }),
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
      let optimisticSticons: import("../../utils/lineSticon.js").SticonResource[] | undefined;
      let optimisticMentions: import("../../utils/mention.js").MentionInfo[] | undefined;
      try {
        const replace = opts?.contentMetadata?.REPLACE;
        if (replace) {
          const parsed = JSON.parse(replace) as {
            sticon?: { resources?: import("../../utils/lineSticon.js").SticonResource[] };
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
        // fail-closed: 平文フォールバックには確認が必要（409）。
        const confirmReason = plainConfirmReason(res);
        if (!res.ok && confirmReason !== undefined) {
          if (!requestPlainConfirmation(chatId, confirmReason)) {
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
          // fail-closed: 平文フォールバックには確認が必要（409）。
          const confirmReason = plainConfirmReason(res);
          if (!res.ok && confirmReason !== undefined) {
            if (!requestPlainConfirmation(chatId, confirmReason)) {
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
          // fail-closed: 平文フォールバックには確認が必要（409）。
          const confirmReason = plainConfirmReason(res);
          if (!res.ok && confirmReason !== undefined) {
            if (!requestPlainConfirmation(chatId, confirmReason)) {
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
          // fail-closed: 平文フォールバックには確認が必要（409）。
          const confirmReason = plainConfirmReason(res);
          if (!res.ok && confirmReason !== undefined) {
            if (!requestPlainConfirmation(chatId, confirmReason)) {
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
        // fail-closed: 平文フォールバックには確認が必要（409）。
        const confirmReason = plainConfirmReason(res);
        if (!res.ok && confirmReason !== undefined) {
          if (!requestPlainConfirmation(chatId, confirmReason)) {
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
              res.deliveryStatus === "unknown"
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
          // fail-closed: 平文フォールバックには確認が必要（409）。
          const confirmReason = plainConfirmReason(res);
          if (!res.ok && confirmReason !== undefined) {
            if (!requestPlainConfirmation(chatId, confirmReason)) {
              window.alert("暗号化できなかったため送信しませんでした");
              return;
            }
            res = await doSend(true);
            if (get().accountId !== accountId) return;
          }
          if (!res.ok) {
            window.alert(
              res.deliveryStatus === "unknown"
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
        let ok = false;
        let failureStatus: Message["status"] = "failed";
        let confirmed: LineMessage | null = null;
        let peerKeyChange: PeerKeyChangeInfo | undefined;
        const capturePeerKeyChange = (res: {
          code?: string;
          peerKeyChange?: PeerKeyChangeInfo;
        }) => {
          if (res.code === "E2EE_PEER_KEY_CHANGED" && res.peerKeyChange) {
            peerKeyChange = res.peerKeyChange;
          }
        };
        // fail-closed: 平文フォールバックには確認が必要（409）。
        // 確認済みチャットでは allowPlain を付け、未確認なら確認後に再送する。
        const wasPlainConfirmed = plainConfirmedChats.has(chatId);
        let confirmReason: string | undefined;
        let plainE2ee: boolean | undefined;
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
            ...(wasPlainConfirmed ? { allowPlain: true } : {}),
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
            ...(wasPlainConfirmed ? { allowPlain: true } : {}),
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
            ...(wasPlainConfirmed ? { allowPlain: true } : {}),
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
            wasPlainConfirmed ? { allowPlain: true } : undefined,
          );
          ok = res.ok;
          if (!res.ok) failureStatus = sendFailureStatus(res);
          capturePeerKeyChange(res);
          confirmed = res.ok ? (res.message ?? null) : null;
          noteResult(res);
        }
        if (get().accountId !== accountId) return;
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
          if (confirmReason !== undefined && !wasPlainConfirmed) {
            if (requestPlainConfirmation(chatId, confirmReason)) {
              await get().retryMessage(id);
            } else {
              get().showNotice("暗号化できなかったため送信しませんでした");
            }
          }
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
