/**
 * LAN モードのサブデバイス認証の共通窓口。
 * index.ts（middleware）と events/stream ルート（接続中の再検証）の両方から使う。
 *
 * S-01: LAN モードはもう env 専用判定ではない。VYLINE_LAN_ACCESS が未設定
 * の場合、bind ホストから推論する (policies.ts の isLanAccessEnabled と
 * 同じ意味論: 非 loopback bind ⇒ LAN モード)。「LAN に出す」操作だけ
 * で認証が有効化されない fail-open を防ぐ。明示の "true"/"false" は
 * 推論より優先する。コンテナデプロイ (VYLINE_CONTAINER=1) では公開
 * アクセスの認証は Cloudflare Access か VYLINE_JWT_* の検証が担うため、推論は適用しない。
 * (Docker Compose は VYLINE_HOST=0.0.0.0 固定だが公開ポート経由の
 * トラフィックがゲートウェイ IP で届くため、明示の既定 false を置く。
 * 詳細は docker-compose.yml のコメント参照。)
 */

import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { isLanAccessEnabled } from "../security/policies.js";
import { IS_CONTAINER_DEPLOYMENT } from "./cfAccess.js";

export interface LanAccessEnvInput {
  lanAccess: string | undefined;
  host: string | undefined;
  container: boolean;
}

/** 環境変数の組み合わせから LAN モードを決める純粋関数 (テスト用に分離)。 */
export function resolveLanAccess(input: LanAccessEnvInput): boolean {
  if (input.container) return input.lanAccess === "true";
  if (input.lanAccess === "true") return true;
  if (input.lanAccess === "false") return false;
  return isLanAccessEnabled(false, input.host ?? "127.0.0.1");
}

/** 起動時に確定した LAN モード (bind ホストは起動後に変わらない)。 */
export const LAN_ACCESS = resolveLanAccess({
  lanAccess: process.env.VYLINE_LAN_ACCESS,
  host: process.env.VYLINE_HOST,
  container: IS_CONTAINER_DEPLOYMENT,
});

/**
 * リクエスト時の LAN モード判定。既存テストが process.env をテスト内で
 * 書き換えるため、ルーター側は起動時定数ではなく毎回読み直す。
 */
export function isLanAccessActive(): boolean {
  return resolveLanAccess({
    lanAccess: process.env.VYLINE_LAN_ACCESS,
    host: process.env.VYLINE_HOST,
    container: process.env.VYLINE_CONTAINER === "1",
  });
}

// EventSource (events/stream) はブラウザからカスタムヘッダを送れない。
// query param はプロキシのアクセスログに残るため、そのパスに限って専用 cookie を受け付ける。
// 他ルートは従来どおりヘッダのみ。
const SUBDEVICE_TOKEN_COOKIE = "vyline-sd-token";
const SUBDEVICE_INSTALLATION_COOKIE = "vyline-sd-installation";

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
