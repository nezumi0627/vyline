/**
 * pushClient.ts
 *
 * Service Worker 登録と Web Push 購読のクライアント側ヘルパー。
 * 通知の許可リクエストはユーザー操作（設定のトグル）からのみ呼ぶこと。
 */
import { api } from "@/api/client";

type WebPushEnableResult =
  { ok: true } | { ok: false; reason: "unsupported" | "denied" | "server" };

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(normalized);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  // 開発サーバーでは古いキャッシュが残ると混乱するので登録しない。
  if (process.env.NODE_ENV !== "production") return;
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch(() => {
      // 登録失敗は致命的ではない（通常の Web アプリとして動き続ける）。
    });
  });
}

function isWebPushSupported(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export async function enableWebPush(
  accountId: string,
  options?: { hideContent?: boolean; mutedChatIds?: string[] },
): Promise<WebPushEnableResult> {
  if (!isWebPushSupported()) return { ok: false, reason: "unsupported" };
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return { ok: false, reason: "denied" };
  try {
    const registration = await navigator.serviceWorker.ready;
    const key = await api.push.vapidPublicKey(accountId);
    if (!key.ok) return { ok: false, reason: "server" };
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key.publicKey),
    });
    const json = subscription.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
      return { ok: false, reason: "server" };
    }
    const res = await api.push.subscribe(accountId, {
      endpoint: json.endpoint,
      keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      ...options,
    });
    if (!res.ok) return { ok: false, reason: "server" };
    return { ok: true };
  } catch {
    return { ok: false, reason: "server" };
  }
}

export async function disableWebPush(accountId: string): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) return;
    await api.push.unsubscribe(accountId, subscription.endpoint).catch(() => undefined);
    await subscription.unsubscribe();
  } catch {
    // 購読解除の失敗は致命的ではない（サーバー側は 410 で掃除される）。
  }
}
