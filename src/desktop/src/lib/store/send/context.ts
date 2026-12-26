/**
 * send/context.ts — createSendSlice が閉じ込めていた共有クロージャ。
 * send.ts から移動（挙動変更なし）。各アクションモジュールはこの
 * コンテキストから必要なものだけを取り出して使う。
 */

import { api } from "../../../api/client.js";
import { mapMessage } from "../../mappers.js";
import type { Message } from "../../store-types.js";
import { buildContactCache, messagePreview } from "../messageUtils.js";
import { type DeliveryCriteria, pickDeliveryMatch } from "../deliveryMatch.js";
import type { Message as LineMessage, PeerKeyChangeInfo } from "@vyline/types";
import type { StoreGet, StoreSet } from "../state.js";

export interface SendContext {
  set: StoreSet;
  get: StoreGet;
  sleep: (ms: number) => Promise<void>;
  handlePeerKeyChanged: (
    accountId: string,
    chatId: string,
    tempId: string,
    res: { ok?: boolean; code?: string; peerKeyChange?: PeerKeyChangeInfo },
  ) => boolean;
  plainConfirmedChats: Set<string>;
  plainConfirmReasonText: (reason?: string) => string;
  plainConfirmReason: (res: unknown) => string | undefined;
  requestPlainConfirmation: (chatId: string, reason?: string) => boolean;
  markPlainDeclined: (tempId: string) => void;
  /** 平文への自動切り替えの設定がオンか（既定 OFF）。オンなら確認なしで再送する。 */
  plainAutoFallbackEnabled: () => boolean;
  notifyPlainSent: (e2ee: boolean | undefined) => void;
  applyConfirmedMessage: (tempId: string, mapped: Message) => void;
  confirmDeliveryByHistory: (args: {
    accountId: string;
    chatId: string;
    tempId: string;
    criteria: DeliveryCriteria;
    adjust?: (m: Message) => Message;
  }) => Promise<void>;
}

export function createSendContext(set: StoreSet, get: StoreGet): SendContext {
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
    res: { ok?: boolean; code?: string; peerKeyChange?: PeerKeyChangeInfo },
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

  /** 平文への自動切り替えの設定がオンか（既定 OFF） */
  const plainAutoFallbackEnabled = (): boolean => get().settings.plainSendAutoFallback === true;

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
    set,
    get,
    sleep,
    handlePeerKeyChanged,
    plainConfirmedChats,
    plainConfirmReasonText,
    plainConfirmReason,
    requestPlainConfirmation,
    markPlainDeclined,
    plainAutoFallbackEnabled,
    notifyPlainSent,
    applyConfirmedMessage,
    confirmDeliveryByHistory,
  };
}
