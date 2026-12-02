/**
 * notify.ts
 *
 * 新着メッセージに対する Web Push 送信。失敗しても同期処理は止めない
 * （fire-and-forget）。失効した購読 (404/410) は台帳から掃除する。
 */
import { getVapidKeys, listSubscriptions, removeSubscription } from "./pushStore.js";
import { sendWebPush } from "./webPush.js";

const VAPID_SUBJECT = "https://github.com/nezumi0627/vyline";

export function notifyNewMessage(
  accountId: string,
  input: { chatMid: string; title: string; body: string },
): void {
  void (async () => {
    try {
      const subscriptions = await listSubscriptions(accountId);
      if (subscriptions.length === 0) return;
      const vapid = await getVapidKeys();
      const payload = JSON.stringify({
        title: input.title,
        body: input.body,
        chatMid: input.chatMid,
      });
      await Promise.all(
        subscriptions.map(async (sub) => {
          try {
            const { status } = await sendWebPush(sub, payload, vapid, VAPID_SUBJECT);
            if (status === 404 || status === 410) {
              await removeSubscription(accountId, sub.endpoint);
            }
          } catch {
            // 個別の購読への送信失敗は致命的ではない。
          }
        }),
      );
    } catch {
      // Push はベストエフォート。同期本体には影響させない。
    }
  })();
}
