/**
 * Cloudflare Access の JWT (Cf-Access-Jwt-Assertion) をバックエンド側でも検証する。
 *
 * VYLINE_CF_ACCESS_TEAM_DOMAIN と VYLINE_CF_ACCESS_AUD の両方が設定されている
 * 場合だけ有効になる。Cloudflare のエッジを経由せずにオリジンへ直接届いた
 * リクエストは、cloudflared が loopback から中継するため LAN ゲートでは
 * 弾けない。Access を通過した証拠はこのヘッダーだけなので、ここで検証する。
 * 片方だけ設定されている場合は設定ミスとして全リクエストを 503 で拒否する。
 */

import { createPublicKey, verify as cryptoVerify, type JsonWebKey } from "node:crypto";
import type { Context } from "hono";
import { logger } from "../logger.js";

const TEAM_DOMAIN = normalizeTeamDomain(process.env.VYLINE_CF_ACCESS_TEAM_DOMAIN);
const ACCESS_AUD = (process.env.VYLINE_CF_ACCESS_AUD ?? "").trim();
const ENABLED = TEAM_DOMAIN !== null && ACCESS_AUD !== "";
const MISCONFIGURED = (TEAM_DOMAIN !== null) !== (ACCESS_AUD !== "");

if (MISCONFIGURED) {
  logger.error(
    "VYLINE_CF_ACCESS_TEAM_DOMAIN and VYLINE_CF_ACCESS_AUD must be set together; " +
      "rejecting all requests until Cloudflare Access verification is fully configured.",
  );
} else if (ENABLED) {
  logger.info(`Cloudflare Access JWT verification enabled (issuer ${TEAM_DOMAIN}).`);
}

function normalizeTeamDomain(raw: string | undefined): string | null {
  const value = (raw ?? "").trim().replace(/\/+$/, "");
  if (!value) return null;
  return value.startsWith("http") ? value : `https://${value}`;
}

interface JwksCache {
  keys: JsonWebKey[];
  fetchedAt: number;
}

const JWKS_TTL_MS = 10 * 60 * 1000;
let jwksCache: JwksCache | null = null;

async function loadJwks(forceRefresh: boolean): Promise<JsonWebKey[]> {
  if (!forceRefresh && jwksCache && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) {
    return jwksCache.keys;
  }
  const response = await fetch(`${TEAM_DOMAIN}/cdn-cgi/access/certs`);
  if (!response.ok) throw new Error(`JWKS fetch failed: ${response.status}`);
  const body = (await response.json()) as { keys?: JsonWebKey[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  jwksCache = { keys, fetchedAt: Date.now() };
  return keys;
}

function base64UrlJson(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf-8")) as Record<string, unknown>;
}

async function verifyAccessJwt(token: string): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = base64UrlJson(headerPart);
  if (header.alg !== "RS256" || typeof header.kid !== "string") return false;

  let keys = await loadJwks(false);
  let jwk = keys.find((key) => (key as { kid?: string }).kid === header.kid);
  if (!jwk) {
    keys = await loadJwks(true);
    jwk = keys.find((key) => (key as { kid?: string }).kid === header.kid);
  }
  if (!jwk) return false;

  const publicKey = createPublicKey({ key: jwk, format: "jwk" });
  const signature = Buffer.from(signaturePart, "base64url");
  const valid = cryptoVerify(
    "RSA-SHA256",
    Buffer.from(`${headerPart}.${payloadPart}`),
    publicKey,
    signature,
  );
  if (!valid) return false;

  const payload = base64UrlJson(payloadPart);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= nowSeconds) return false;
  if (payload.iss !== TEAM_DOMAIN) return false;
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  return audiences.includes(ACCESS_AUD);
}

export async function requireCfAccess(c: Context, next: () => Promise<void>) {
  if (MISCONFIGURED) {
    return c.json({ ok: false, error: "cloudflare access is not fully configured" }, 503);
  }
  if (!ENABLED) return next();
  const token = c.req.header("cf-access-jwt-assertion") ?? "";
  let valid = false;
  if (token) {
    try {
      valid = await verifyAccessJwt(token);
    } catch {
      valid = false;
    }
  }
  if (!valid) {
    return c.json({ ok: false, error: "cloudflare access verification failed" }, 401);
  }
  return next();
}
