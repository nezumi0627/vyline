/**
 * notify.ts
 *
 * 新着メッセージに対する Web Push 送信。失敗しても同期処理は止めない
 * （fire-and-forget）。失効した購読 (404/410) は台帳から掃除する。
 */
import { findSubdeviceByInstallationHash } from "../storage/subdeviceStore.js";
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
      await Promise.all(
        subscriptions.map(async (sub) => {
          try {
            // ブロック済みサブデバイスには送らない（購読自体は残し、ブロック
            // 解除で届くようにする）。台帳に無い installation はオーナー自身
            // のブラウザなので対象外。ミュート中のトークも送らない。
            if (sub.mutedChatIds?.includes(input.chatMid)) return;
            if (sub.installationIdHash) {
              const device = await findSubdeviceByInstallationHash(sub.installationIdHash);
              if (device?.blocked) return;
            }
            const payload = JSON.stringify({
              title: input.title,
              body: sub.hideContent === false ? input.body : "メッセージを受信しました",
              chatMid: input.chatMid,
            });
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
