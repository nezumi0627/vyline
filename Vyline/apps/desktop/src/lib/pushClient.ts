/**
 * pushClient.ts
 *
 * Service Worker 登録と Web Push 購読のクライアント側ヘルパー。
 * 通知の許可リクエストはユーザー操作（設定のトグル）からのみ呼ぶこと。
 */
import { captureBackendFetch } from "@/api/client";

export type WebPushEnableResult =
  | { ok: true }
  | { ok: false; reason: "unsupported" | "denied" | "server" };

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
  // Dev (Vite HMR) では古いキャッシュが残ると混乱するので登録しない。
  if (import.meta.hot) return;
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch(() => {
      // 登録失敗は致命的ではない（通常の Web アプリとして動き続ける）。
    });
  });
}

export function isWebPushSupported(): boolean {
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
    const fetcher = captureBackendFetch();
    const keyRes = await fetcher(`/push/${encodeURIComponent(accountId)}/vapid-public-key`);
    const keyJson = (await keyRes.json()) as { ok?: boolean; publicKey?: string };
    if (!keyRes.ok || !keyJson.ok || !keyJson.publicKey) return { ok: false, reason: "server" };
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(keyJson.publicKey),
    });
    const json = subscription.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
      return { ok: false, reason: "server" };
    }
    const res = await fetcher(`/push/${encodeURIComponent(accountId)}/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: json.endpoint,
        keys: json.keys,
        ...(options?.hideContent !== undefined ? { hideContent: options.hideContent } : {}),
        ...(options?.mutedChatIds !== undefined ? { mutedChatIds: options.mutedChatIds } : {}),
      }),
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
    const fetcher = captureBackendFetch();
    await fetcher(`/push/${encodeURIComponent(accountId)}/unsubscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    }).catch(() => undefined);
    await subscription.unsubscribe();
  } catch {
    // 購読解除の失敗は致命的ではない（サーバー側は 410 で掃除される）。
  }
}
