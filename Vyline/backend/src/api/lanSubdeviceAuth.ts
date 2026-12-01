/**
 * LAN モードのサブデバイス認証の共通窓口。
 * index.ts（middleware）と events/stream ルート（接続中の再検証）の両方から使う。
 */

import type { Context } from "hono";
import { getCookie } from "hono/cookie";

export const LAN_ACCESS = process.env.VYLINE_LAN_ACCESS === "true";

// EventSource (events/stream) はブラウザからカスタムヘッダを送れない。
// query param はプロキシのアクセスログに残るため、そのパスに限って専用 cookie を受け付ける。
// 他ルートは従来どおりヘッダのみ。
export const SUBDEVICE_TOKEN_COOKIE = "vyline-sd-token";
export const SUBDEVICE_INSTALLATION_COOKIE = "vyline-sd-installation";

function isEventsStreamRequest(path: string) {
  return /^\/(?:api\/)?line\/[^/]+\/events\/stream$/.test(path);
}

export function subdeviceInstallationId(c: Context) {
  const header = c.req.header("x-vyline-installation-id");
  if (header) return header;
  if (isEventsStreamRequest(c.req.path)) return getCookie(c)[SUBDEVICE_INSTALLATION_COOKIE];
  return undefined;
}

export function subdeviceBearer(c: Context) {
  const auth = c.req.header("authorization") ?? "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  if (isEventsStreamRequest(c.req.path)) return getCookie(c)[SUBDEVICE_TOKEN_COOKIE] ?? "";
  return "";
}

/** LAN モードで loopback 以外から来た接続か。true ならサブデバイスセッションの再検証が必要。 */
export function isLanRemoteRequest(c: Context) {
  return LAN_ACCESS && c.req.header("x-vyline-local-request") !== "1";
}
