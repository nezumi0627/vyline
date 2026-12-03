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
  | { kind: "enabled"; config: CfAccessConfig };

function loadState(): CfAccessState {
  const rawDomain = process.env.VYLINE_CF_ACCESS_TEAM_DOMAIN?.trim() ?? "";
  const audience = process.env.VYLINE_CF_ACCESS_AUD?.trim() ?? "";
  if (!rawDomain && !audience) return { kind: "disabled" };
  if (!rawDomain || !audience) return { kind: "misconfigured" };
  const host = rawDomain.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  return { kind: "enabled", config: { teamDomain: `https://${host}`, audience } };
}

const state = loadState();

interface Jwk extends JsonWebKey {
  kid?: string;
}

let jwksCache: { keys: Jwk[]; fetchedAt: number } | null = null;
const JWKS_TTL_MS = 10 * 60 * 1000;

async function fetchJwks(teamDomain: string, force: boolean): Promise<Jwk[]> {
  if (!force && jwksCache && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) {
    return jwksCache.keys;
  }
  const res = await fetch(`${teamDomain}/cdn-cgi/access/certs`);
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
    // 鍵ローテーション直後に備え、未知の kid では1回だけ再取得する。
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
