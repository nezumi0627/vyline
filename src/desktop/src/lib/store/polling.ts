/**
 * イベント/差分ポーリングとギャップ補完 のスライス。
 */

import type { State, StoreGet, StoreSet } from "./state.js";
import { api } from "../../api/client.js";
import { enableWebPush } from "../pushClient.js";
import { shouldHidePushContent } from "../pushHide.js";
import { shouldThrottleDeltaPoll } from "../deltaPollPolicy.js";
import {
  findLatestReceivedMessage,
  markReceivedMessagesReadThrough,
} from "../readReceiptSelection.js";
import { isAfterChatMessageWatermark } from "./readWatermarks.js";
import {
  DELTA_POLL_MIN_MS,
  accountChatKey,
  backfillInflight,
  chatListRefreshTimer,
  eventPollCursor,
  lastDeltaPollAt,
  pollIncomingInflight,
} from "./runtime.js";
import type { Message as LineMessage } from "@vyline/types";

const CHAT_LIST_REFRESH_DEBOUNCE_MS = 2_000;

/** chat:update / membership は連発しうるので trailing debounce で一覧を 1 回だけ再取得する。 */
function scheduleChatListRefresh(get: StoreGet): void {
  if (chatListRefreshTimer.current) return;
  chatListRefreshTimer.current = setTimeout(() => {
    chatListRefreshTimer.current = null;
    void get()
      .refreshChatsSilently()
      .catch(() => undefined);
  }, CHAT_LIST_REFRESH_DEBOUNCE_MS);
}

// The account whose Web Push subscription was last re-registered. Users who
// enabled Web notifications before subscriptions existed (or on another
// browser profile) otherwise stay unsubscribed while the settings UI shows
// the feature as on. Re-checked whenever the active account changes.
let pushSubscriptionEnsuredFor: string | null = null;
let pushMutedSyncKey: string | null = null;

async function showPageNotification(title: string, options: NotificationOptions): Promise<void> {
  // The Notification constructor is unsupported on several mobile browsers;
  // the service worker registration can always show the notification.
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) {
      await registration.showNotification(title, options);
      return;
    }
  } catch {
    // Fall through to the constructor.
  }
  try {
    new Notification(title, options);
  } catch {
    // Unsupported environment: no in-page notification.
  }
}

export function createPollingSlice(
  set: StoreSet,
  get: StoreGet,
): Pick<State, "backfillChat" | "pollMessagesDelta" | "pollIncoming"> {
  return {
    backfillChat: async (chatId) => {
      const accountId = get().accountId;
      if (!accountId || !chatId) return;
      const chatKey = accountChatKey(accountId, chatId);
      const inflight = backfillInflight.get(chatKey);
      if (inflight) return inflight;

      let task!: Promise<void>;
      task = (async () => {
        try {
          const res = await api.line.getPreviousMessagesV2WithRequest(accountId, chatId, 50, {
            force: true,
          });
          if (get().accountId !== accountId) return;
          if (res.ok && res.messages?.length) {
            get().mergeIncomingMessages(chatId, res.messages, { silent: true });
          }
        } catch {
          /* silent */
        }
      })();
      backfillInflight.set(chatKey, task);
      void task.finally(() => {
        if (backfillInflight.get(chatKey) === task) backfillInflight.delete(chatKey);
      });
      return task;
    },

    pollMessagesDelta: async (chatId) => {
      const { accountId, messages } = get();
      if (!accountId || !chatId) return;
      const now = Date.now();
      const chatKey = accountChatKey(accountId, chatId);
      const lastAt = lastDeltaPollAt.get(chatKey) ?? 0;
      if (now - lastAt < DELTA_POLL_MIN_MS) return;

      const chatMsgs = messages.filter(
        (m) => m.chatId === chatId && m.id && !m.id.startsWith("pending_"),
      );
      const lastId = chatMsgs.length > 0 ? chatMsgs[chatMsgs.length - 1]!.id : undefined;
      // 非 pending メッセージが無い（全送信中/初回）場合は通常取得にフォールバックして足場を作る
      if (!lastId) {
        lastDeltaPollAt.set(chatKey, Date.now());
        await get()
          .refreshMessages(chatId, { force: true })
          .catch(() => undefined);
        return;
      }
      const started = Date.now();
      let responseOk = false;
      try {
        const res = await api.line.getMessageDelta(accountId, chatId, lastId, 15);
        if (get().accountId !== accountId) return;
        responseOk = res.ok;
        if (res.ok && res.messages?.length) {
          get().mergeIncomingMessages(chatId, res.messages);
        }
      } catch {
        /* silent */
      }
      // 成功、またはRPC が遅かった場合のみ間隔を空けてキュー負荷を抑える。
      if (shouldThrottleDeltaPoll(responseOk, Date.now() - started)) {
        lastDeltaPollAt.set(chatKey, Date.now());
      }
    },

    pollIncoming: async () => {
      const accountId = get().accountId;
      if (!accountId) return;

      const inflight = pollIncomingInflight.get(accountId);
      if (inflight) return inflight;

      let task!: Promise<void>;
      task = (async () => {
        const cursor = eventPollCursor.get(accountId) ?? 0;
        try {
          const res = await api.line.fetchOperations(accountId, cursor);
          if (get().accountId !== accountId) return;
          const current = get();
          if (
            current.settings.webNotificationsEnabled &&
            typeof Notification !== "undefined" &&
            Notification.permission === "granted" &&
            pushSubscriptionEnsuredFor !== accountId
          ) {
            pushSubscriptionEnsuredFor = accountId;
            const initialMuted = current.chats.filter((chat) => chat.muted).map((chat) => chat.id);
            pushMutedSyncKey = [...initialMuted].sort().join("\n");
            void enableWebPush(accountId, {
              hideContent: shouldHidePushContent(current.settings),
              mutedChatIds: initialMuted,
            });
          }
          // ミュート一覧の変化を購読へ反映する。再読込直後は ensure の時点で
          // トーク一覧が未読込でミュート一覧が空になることがあるため、
          // 一覧が揃った後のポーリングで差分を検知して再購読する。
          // 設定インポート等でミュート状態が変わった場合もここで追随する。
          if (
            current.settings.webNotificationsEnabled &&
            typeof Notification !== "undefined" &&
            Notification.permission === "granted" &&
            pushSubscriptionEnsuredFor === accountId
          ) {
            const mutedChatIds = current.chats.filter((chat) => chat.muted).map((chat) => chat.id);
            const key = [...mutedChatIds].sort().join("\n");
            if (key !== pushMutedSyncKey) {
              pushMutedSyncKey = key;
              void enableWebPush(accountId, {
                hideContent: shouldHidePushContent(current.settings),
                mutedChatIds,
              }).catch(() => {
                pushMutedSyncKey = null;
              });
            }
          }
          if (res.ok) {
            if (res.reset) {
              // バッファが失われた（再起動 / 追い出し）→ カーソルを現在に合わせ再同期
              eventPollCursor.set(accountId, res.seq ?? res.cursor ?? 0);
              void get().refreshChatsSilently();
              const { activeChatId } = get();
              if (activeChatId) void get().pollMessagesDelta(activeChatId);
              return;
            }
            if (res.cursor != null) eventPollCursor.set(accountId, res.cursor);
            if (res.events?.length) {
              const byChat = new Map<string, LineMessage[]>();
              for (const ev of res.events) {
                if (ev.kind === "message") {
                  const list = byChat.get(ev.chatMid) ?? [];
                  list.push(ev.message);
                  byChat.set(ev.chatMid, list);
                } else if (ev.kind === "revoke") {
                  get().applyRevoked(ev.chatMid, ev.messageId);
                } else if (ev.kind === "read") {
                  // 外部クライアントで既読された場合も自分の未読をすぐ反映する。
                  set((st) => {
                    const latest = findLatestReceivedMessage(st.messages, ev.chatMid);
                    return {
                      chats: st.chats.map((chat) =>
                        chat.id === ev.chatMid ? { ...chat, unread: 0 } : chat,
                      ),
                      messages: latest
                        ? markReceivedMessagesReadThrough(st.messages, ev.chatMid, latest)
                        : st.messages,
                    };
                  });
                  void get()
                    .refreshReadReceipts(ev.chatMid, { force: true })
                    .catch(() => undefined);
                  void get()
                    .refreshChatsSilently()
                    .catch(() => undefined);
                } else if (ev.kind === "reaction") {
                  // リアクション更新: delta 経由で reactions 付きメッセージを回収
                  const active = get().activeChatId;
                  if (active === ev.chatMid) {
                    lastDeltaPollAt.delete(accountChatKey(accountId, ev.chatMid));
                    void get()
                      .pollMessagesDelta(ev.chatMid)
                      .catch(() => undefined);
                  }
                } else if (ev.kind === "chat:update" || ev.kind === "membership") {
                  // グループ名変更・メンバー増減。push 経路では即時に届くので一覧を追従させる。
                  scheduleChatListRefresh(get);
                } else if (ev.kind === "e2ee:keyMismatch") {
                  // #541: 自分の keychain 鍵がサーバと不一致。アカウント単位の警告。
                  // 相手 mid は無いためトーク単位の表示はできない。
                  const prev = get().e2eeSelfKeyMismatch;
                  set({
                    e2eeSelfKeyMismatch: {
                      accountId,
                      keyId: ev.keyId,
                      reason: ev.reason ?? "",
                      detectedAt: Date.now(),
                    },
                    // 新しい keyId のときだけダイアログを開く。
                    e2eeSelfKeyDialogOpen:
                      prev?.keyId === ev.keyId ? get().e2eeSelfKeyDialogOpen : true,
                  });
                } else if (ev.kind === "e2ee:keyUnverified") {
                  // #541: 照合不能のため未検証で保存。控えめな表示のみ。送信は止めない。
                  set({
                    e2eeSelfKeyUnverified: {
                      accountId,
                      keyId: ev.keyId,
                      reason: ev.reason ?? "",
                      detectedAt: Date.now(),
                    },
                  });
                }
              }
              for (const [chatId, msgs] of byChat) {
                const state = get();
                if (
                  state.settings.webNotificationsEnabled &&
                  document.visibilityState === "hidden" &&
                  state.activeChatId !== chatId &&
                  typeof Notification !== "undefined" &&
                  Notification.permission === "granted"
                ) {
                  const knownIds = new Set(
                    state.messages
                      .filter((message) => message.chatId === chatId)
                      .map((message) => message.id),
                  );
                  const chat = state.chats.find((item) => item.id === chatId);
                  const fresh = msgs.find(
                    (message) =>
                      !knownIds.has(message.id) &&
                      message.from !== state.self.mid &&
                      message.from !== state.accountId &&
                      (!chat || isAfterChatMessageWatermark(message.id, message.createdTime, chat)),
                  );
                  if (fresh && !chat?.muted) {
                    // 画面内通知もプッシュと同じ実効フラグで隠す（配信者モード
                    // ON でも内容を出さない）。
                    const hidePageNotification = shouldHidePushContent(state.settings);
                    void showPageNotification(
                      hidePageNotification ? "新しいメッセージ" : chat?.name || "Vyline",
                      {
                        body: hidePageNotification
                          ? "メッセージを受信しました"
                          : (fresh.text || "メディアを受信しました").slice(0, 160),
                        tag: `vyline:${accountId}:${chatId}`,
                      },
                    );
                  }
                }
                get().mergeIncomingMessages(chatId, msgs);
              }
            }
          }
        } catch {
          /* silent poll */
        }

        if (get().accountId !== accountId) return;
        const { activeChatId } = get();
        // Push の取りこぼしを差分で補う。遅いRPCを待ってイベントpollを止めない。
        if (activeChatId) {
          void get().pollMessagesDelta(activeChatId);
        }
      })();

      pollIncomingInflight.set(accountId, task);
      void task.finally(() => {
        if (pollIncomingInflight.get(accountId) === task) {
          pollIncomingInflight.delete(accountId);
        }
      });
      return task;
    },
  };
}
