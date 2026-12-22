/**
 * backend/src/api/cfAccess.ts — Cloudflare Access の JWT をオリジン側でも検証する。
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
 * がある場合、Access の両変数なしでは起動拒否 (assertContainerAccessConfigured)
 * かつ全リクエストを 503 にする。誤設定ひとつで /auth/token/:id を含む
 * 全 API が無認証で公開されるのを、構造上防ぐ。
 */
import { createPublicKey, verify as cryptoVerify, type JsonWebKey } from "node:crypto";
import type { Context, Next } from "hono";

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

const state = loadState();

/** 全リクエスト (/healthz を除く) の Access JWT をバックエンドで検証しているか。 */
export const IS_CF_ACCESS_ENABLED = state.kind === "enabled";

/**
 * S-01: コンテナデプロイで Access 未設定・設定不備のまま起動しない。
 * ローカル実行 (マーカーなし) では何もしない。
 */
export function assertContainerAccessConfigured(): void {
  if (state.kind === "containerWithoutAccess") {
    throw new Error(
      "VYLINE_CONTAINER=1 is set but VYLINE_CF_ACCESS_TEAM_DOMAIN and " +
        "VYLINE_CF_ACCESS_AUD are not both set; refusing to start a publicly " +
        "reachable backend without Cloudflare Access verification. Set both " +
        "variables (Cloudflare Access application) or unset VYLINE_CONTAINER.",
    );
  }
  if (state.kind === "misconfigured") {
    throw new Error(
      "Only one of VYLINE_CF_ACCESS_TEAM_DOMAIN / VYLINE_CF_ACCESS_AUD is set; " +
        "set both or neither.",
    );
  }
}

interface Jwk extends JsonWebKey {
  kid?: string;
}

let jwksCache: { keys: Jwk[]; fetchedAt: number } | null = null;
const JWKS_TTL_MS = 10 * 60 * 1000;

// S-04: JWKS 取得のタイムアウト (5秒)。タイムアウトなしでは取得先の
// ハングがリクエスト処理を占有し続ける。
const JWKS_FETCH_TIMEOUT_MS = 5_000;

// S-04: 未知の kid による強制再取得の最短間隔 (60秒)。ランダムな kid を
// 持つ JWT の大量送信で JWKS 取得が蓄積するのを防ぐ。
const FORCED_JWKS_REFETCH_MIN_INTERVAL_MS = 60 * 1000;
let lastForcedJwksFetchAt = 0;

/** 強制再取得をしてよい間隔が空いているか (テスト用に分離)。 */
export function isForcedJwksRefetchAllowed(lastForcedAtMs: number, nowMs: number): boolean {
  return nowMs - lastForcedAtMs >= FORCED_JWKS_REFETCH_MIN_INTERVAL_MS;
}

async function fetchJwks(teamDomain: string, force: boolean): Promise<Jwk[]> {
  if (!force && jwksCache && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) {
    return jwksCache.keys;
  }
  if (force) {
    if (!isForcedJwksRefetchAllowed(lastForcedJwksFetchAt, Date.now())) {
      return jwksCache?.keys ?? [];
    }
    lastForcedJwksFetchAt = Date.now();
  }
  const res = await fetch(`${teamDomain}/cdn-cgi/access/certs`, {
    signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`JWKS fetch failed: ${res.status}`);
  const body = (await res.json()) as { keys?: Jwk[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  jwksCache = { keys, fetchedAt: Date.now() };
  return keys;
}

function base64UrlDecode(segment: string): Buffer {
  return Buffer.from(segment.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

async function verifyAccessJwt(token: string, config: CfAccessConfig): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [headerSeg, payloadSeg, signatureSeg] = parts as [string, string, string];
  let header: { alg?: string; kid?: string };
  let payload: { aud?: string | string[]; exp?: number; iss?: string };
  try {
    header = JSON.parse(base64UrlDecode(headerSeg).toString("utf8")) as typeof header;
    payload = JSON.parse(base64UrlDecode(payloadSeg).toString("utf8")) as typeof payload;
  } catch {
    return false;
  }
  if (header.alg !== "RS256" || !header.kid) return false;
  if (payload.iss !== config.teamDomain) return false;
  const audiences = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
  if (!audiences.includes(config.audience)) return false;

  let keys = await fetchJwks(config.teamDomain, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    // 鍵ローテーション直後に備え、未知の kid では再取得する。ただし
    // S-04: 強制再取得は 60 秒に 1 回まで (fetchJwks 側で制限)。
    keys = await fetchJwks(config.teamDomain, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) return false;
  const publicKey = createPublicKey({ key: jwk, format: "jwk" });
  const signingInput = Buffer.from(`${headerSeg}.${payloadSeg}`, "utf8");
  if (!cryptoVerify("RSA-SHA256", signingInput, publicKey, base64UrlDecode(signatureSeg))) {
    return false;
  }
  // 有効期限は最後に照合する。JWKS の取得に時間がかかっても、取得中に
  // 期限切れになったトークンを受理しないため。
  return typeof payload.exp === "number" && payload.exp * 1000 > Date.now();
}

function rejection(status: number, error: string): Response {
  return Response.json({ ok: false, error }, { status });
}

/**
 * リクエストが Access 検証で拒否される場合はそのレスポンスを、
 * 通過する場合は null を返す。Hono の外で処理する経路
 * (通話 WebSocket のアップグレード) からも使う。
 */
export async function checkCfAccess(req: Request): Promise<Response | null> {
  if (state.kind === "disabled") return null;
  if (state.kind === "containerWithoutAccess") {
    return rejection(503, "cloudflare access is not configured for this deployment");
  }
  if (state.kind === "misconfigured") {
    return rejection(503, "cloudflare access is not fully configured");
  }
  const token = req.headers.get("cf-access-jwt-assertion");
  if (!token) return rejection(401, "cloudflare access verification failed");
  try {
    const ok = await verifyAccessJwt(token, state.config);
    return ok ? null : rejection(401, "cloudflare access verification failed");
  } catch {
    return rejection(401, "cloudflare access verification failed");
  }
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
