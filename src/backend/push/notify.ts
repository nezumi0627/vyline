/**
 * notify.ts
 *
 * 新着メッセージに対する Web Push 送信。失敗しても同期処理は止めない
 * （fire-and-forget）。失効した購読 (404/410) は台帳から掃除する。
 */
import { findSubdeviceByInstallationHash } from "../storage/subdeviceStore.js";
import { getVapidKeys, listSubscriptions, removeSubscription } from "./pushStore.js";
import { sendWebPush } from "./webPush.js";

const VAPID_SUBJECT = "https://github.com/vyline-dev/vyline";

export type PushNotificationInput = {
  chatMid: string;
  /** トーク名（1:1 は送信者名、グループはグループ名）。 */
  title: string;
  /** メッセージ本文（グループでは「送信者名: 本文」）。 */
  body: string;
  senderName?: string;
  /** 送信者のアバター画像 URL。無ければ既定アイコン。 */
  iconUrl?: string;
};

export type PushPayload = {
  title: string;
  body: string;
  chatMid: string;
  senderName?: string;
  icon?: string;
};

/**
 * 購読ごとのペイロードを組み立てる。「通知の内容を隠す」モードの購読には
 * 送信者名・アイコンを含めない。ペイロード自体がプッシュサーバー経由で
 * 端末に届くため、表示時に使わないだけでは情報が漏れる。
 * アイコンは https の URL だけ通す。
 */
export function buildPushPayload(input: PushNotificationInput, hideContent: boolean): PushPayload {
  if (hideContent) {
    return { title: "Vyline", body: "メッセージを受信しました", chatMid: input.chatMid };
  }
  return {
    title: input.title,
    body: input.body,
    chatMid: input.chatMid,
    ...(input.senderName ? { senderName: input.senderName } : {}),
    ...(input.iconUrl?.startsWith("https://") ? { icon: input.iconUrl } : {}),
  };
}

export function notifyNewMessage(accountId: string, input: PushNotificationInput): void {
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
            // 隠す設定は購読ごとに持つ。未記録の旧購読は UI の既定に
            // 合わせて隠す扱い（hideContent === false のときだけ表示）。
            const payload = JSON.stringify(buildPushPayload(input, sub.hideContent !== false));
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
