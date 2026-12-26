/**
 * src/backend/api/cfAccess.ts — Cloudflare Access の JWT をオリジン側でも検証する。
 *
 * Cloudflare Access はエッジで認証するが、cloudflared 経由のリクエストは
 * オリジンには loopback から届くため、LAN ゲートでは Access を通過して
 * いないリクエストと区別できない。VYLINE_CF_ACCESS_TEAM_DOMAIN と
 * VYLINE_CF_ACCESS_AUD の両方が設定されている場合に限り、
 * Cf-Access-Jwt-Assertion ヘッダーをチームの JWKS で検証する。
 *
 * - 両方未設定: 何もしない (従来どおりエッジ側の Access に任せる)。
 * - 片方だけ設定: 設定ミスとして全リクエストを 503 で拒否する
 *   (管理シークレットと同じフェイルクローズ方針)。
 * - チームドメインは常に https://<host> へ正規化する。http:// で
 *   指定されても JWKS の取得と iss の照合は https で行う (平文で
 *   署名鍵を取得すると経路上の第三者に鍵を差し替えられ、検証
 *   そのものが無効化されるため)。
 *
 * S-01 (fail-closed 公開デプロイ): コンテナ実行を示すマーカー
 * (VYLINE_CONTAINER=1。Cloudflare Worker / Render プリセットが設定)
 * がある場合、Access の両変数か VYLINE_JWT_* なしでは起動拒否
 * (assertContainerAccessConfigured) かつ全リクエストを 503 にする。
 * 誤設定ひとつで /auth/token/:id を含む全 API が無認証で公開されるのを、
 * 構造上防ぐ。
 *
 * Cloudflare Access 以外の認証プロキシでは、代わりに VYLINE_JWT_* の
 * 検証 (proxyJwt.ts) を同じ場所で行う。両方を設定したら起動しない
 * (cf-connecting-ip を信じてよいのは Access を通ったときだけのため)。
 */
import type { Context, Next } from "hono";
import { childLogger } from "../logger.js";
import { createJwtVerifier, isAllowedIdentity, resolveProxyJwtState } from "./proxyJwt.js";

export { isForcedJwksRefetchAllowed } from "./proxyJwt.js";

interface CfAccessConfig {
  /** 常に https://<host> 形式へ正規化したチームドメイン */
  teamDomain: string;
  audience: string;
}

type CfAccessState =
  | { kind: "disabled" }
  | { kind: "misconfigured" }
  | { kind: "containerWithoutAccess" }
  | { kind: "enabled"; config: CfAccessConfig };

/** コンテナ実行 (公開デプロイ) を示すマーカー。Worker / Render プリセットが設定する。 */
export const IS_CONTAINER_DEPLOYMENT = process.env.VYLINE_CONTAINER === "1";

export interface CfAccessEnvInput {
  teamDomain: string;
  audience: string;
  container: boolean;
}

/** 環境変数の組み合わせから状態を決める純粋関数 (テスト用に分離)。 */
export function resolveCfAccessState(input: CfAccessEnvInput): CfAccessState {
  const rawDomain = input.teamDomain.trim();
  const audience = input.audience.trim();
  if (!rawDomain && !audience) {
    return input.container ? { kind: "containerWithoutAccess" } : { kind: "disabled" };
  }
  if (!rawDomain || !audience) return { kind: "misconfigured" };
  const host = rawDomain.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  return { kind: "enabled", config: { teamDomain: `https://${host}`, audience } };
}

function loadState(): CfAccessState {
  return resolveCfAccessState({
    teamDomain: process.env.VYLINE_CF_ACCESS_TEAM_DOMAIN ?? "",
    audience: process.env.VYLINE_CF_ACCESS_AUD ?? "",
    container: IS_CONTAINER_DEPLOYMENT,
  });
}

const log = childLogger("api:proxy-jwt");
const state = loadState();
const proxyJwt = resolveProxyJwtState(process.env);

const verifyAccessJwt =
  state.kind === "enabled" &&
  createJwtVerifier({
    issuer: state.config.teamDomain,
    audience: state.config.audience,
    algorithms: ["RS256"],
    jwksUrl: `${state.config.teamDomain}/cdn-cgi/access/certs`,
    redirect: "follow",
  });

const verifyProxyJwt =
  proxyJwt.kind === "enabled" &&
  createJwtVerifier({
    ...proxyJwt.config,
    algorithms: ["RS256", "ES256"],
    onFetchError: (err) =>
      log.warn({ reason: err instanceof Error ? err.message : "unknown" }, "jwks fetch failed"),
  });

/**
 * 全リクエスト (/healthz を除く) の Access JWT をバックエンドで検証しているか。
 * 汎用の VYLINE_JWT_* では false のまま (cf-connecting-ip を信じない)。
 */
export const IS_CF_ACCESS_ENABLED = state.kind === "enabled";

/** Access か VYLINE_JWT_* の検証を、全リクエスト (/healthz を除く) に求めているか。 */
export const IS_PROXY_JWT_REQUIRED = IS_CF_ACCESS_ENABLED || proxyJwt.kind === "enabled";

/**
 * S-01: コンテナデプロイで Access も VYLINE_JWT_* も未設定のまま起動しない。
 * 設定の不備は、ローカル実行 (マーカーなし) でも起動しない。
 */
export function assertContainerAccessConfigured(): void {
  if (proxyJwt.kind === "misconfigured") throw new Error(proxyJwt.reason);
  if (proxyJwt.kind === "enabled") return;
  if (state.kind === "containerWithoutAccess") {
    throw new Error(
      "VYLINE_CONTAINER=1 is set but VYLINE_CF_ACCESS_TEAM_DOMAIN and " +
        "VYLINE_CF_ACCESS_AUD are not both set; refusing to start a publicly " +
        "reachable backend without Cloudflare Access verification. Set both " +
        "variables (Cloudflare Access application), set VYLINE_JWT_* for another " +
        "authenticating proxy, or unset VYLINE_CONTAINER.",
    );
  }
  if (state.kind === "misconfigured") {
    throw new Error(
      "Only one of VYLINE_CF_ACCESS_TEAM_DOMAIN / VYLINE_CF_ACCESS_AUD is set; " +
        "set both or neither.",
    );
  }
}

function rejection(status: number, error: string): Response {
  return Response.json({ ok: false, error }, { status });
}

/**
 * リクエストが Access (または VYLINE_JWT_*) の検証で拒否される場合はそのレスポンスを、
 * 通過する場合は null を返す。Hono の外で処理する経路
 * (通話 WebSocket のアップグレード) からも使う。
 */
export async function checkCfAccess(req: Request): Promise<Response | null> {
  if (proxyJwt.kind === "misconfigured") {
    return rejection(503, "proxy jwt verification is not configured correctly");
  }
  if (verifyProxyJwt && proxyJwt.kind === "enabled") {
    const { header, allowed } = proxyJwt.config;
    const claims = await verifyProxyJwt(req.headers.get(header) ?? "").catch(() => null);
    if (claims && isAllowedIdentity(claims, allowed)) return null;
    return rejection(401, "proxy jwt verification failed");
  }
  if (state.kind === "containerWithoutAccess") {
    return rejection(503, "cloudflare access is not configured for this deployment");
  }
  if (state.kind === "misconfigured") {
    return rejection(503, "cloudflare access is not fully configured");
  }
  if (!verifyAccessJwt) return null;
  const token = req.headers.get("cf-access-jwt-assertion") ?? "";
  const claims = await verifyAccessJwt(token).catch(() => null);
  return claims ? null : rejection(401, "cloudflare access verification failed");
}

export async function requireCfAccess(c: Context, next: Next): Promise<Response | undefined> {
  // プラットフォームのヘルスチェック (Render / Fly.io / Docker) は JWT を
  // 付けないため、機密を返さない /healthz だけは検証対象から外す。
  if (c.req.path === "/healthz") {
    await next();
    return;
  }
  const rejected = await checkCfAccess(c.req.raw);
  if (rejected) return rejected;
  await next();
}
