/**
 * src/backend/api/proxyJwt.ts — 認証プロキシが付ける JWT の検証。
 *
 * createJwtVerifier は Cloudflare Access (cfAccess.ts) と汎用の
 * VYLINE_JWT_* が共用する。resolveProxyJwtState は VYLINE_JWT_* を読む。
 * 設定の手順は docs/selfhosting.md を参照。
 */
import { createPublicKey, verify as cryptoVerify, type webcrypto } from "node:crypto";

interface Jwk extends webcrypto.JsonWebKey {
  kid?: string;
}

export interface JwtClaims {
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  nbf?: unknown;
  sub?: unknown;
  email?: unknown;
  email_verified?: unknown;
}

/** 受け付ける alg と、その alg で使ってよい鍵。none と HS256 はここに無いため通らない。 */
const KEY_MATCHES_ALG = {
  RS256: (key: Jwk) => key.kty === "RSA",
  ES256: (key: Jwk) => key.kty === "EC" && key.crv === "P-256",
};
type JwtAlgorithm = keyof typeof KEY_MATCHES_ALG;

/** 鍵の種類に加え、JWKS に用途 (use・alg・key_ops) が書いてあればそれも照らす。 */
function isKeyFor(alg: JwtAlgorithm, key: Jwk): boolean {
  return (
    KEY_MATCHES_ALG[alg](key) &&
    (key.use ?? "sig") === "sig" &&
    (key.alg ?? alg) === alg &&
    (key.key_ops ?? ["verify"]).includes("verify")
  );
}

export interface JwtVerifierOptions {
  /** iss と完全に一致させる値 */
  issuer: string;
  audience: string;
  algorithms: readonly JwtAlgorithm[];
  /** 省略時は発行元の OpenID Connect discovery から調べる */
  jwksUrl?: string | undefined;
  /** "error" ならリダイレクトを失敗として扱う (別のホストの鍵を使わないため) */
  redirect?: "error" | "follow";
  /** 公開鍵の取得に失敗したときに呼ぶ */
  onFetchError?: (err: unknown) => void;
}

const JWKS_TTL_MS = 10 * 60 * 1000;

// S-04: JWKS 取得のタイムアウト (5秒)。タイムアウトなしでは取得先の
// ハングがリクエスト処理を占有し続ける。
const JWKS_FETCH_TIMEOUT_MS = 5_000;

// S-04: 未知の kid による強制再取得の最短間隔 (60秒)。ランダムな kid を
// 持つ JWT の大量送信で JWKS 取得が蓄積するのを防ぐ。
const FORCED_JWKS_REFETCH_MIN_INTERVAL_MS = 60 * 1000;

/** 取得に失敗した後、次の取得までに空ける間隔。 */
const JWKS_FAILURE_RETRY_MS = 10 * 1000;

/** nbf の確認で許す時計のずれ。 */
const NBF_CLOCK_SKEW_MS = 60 * 1000;

/** 強制再取得をしてよい間隔が空いているか (テスト用に分離)。 */
export function isForcedJwksRefetchAllowed(lastForcedAtMs: number, nowMs: number): boolean {
  return nowMs - lastForcedAtMs >= FORCED_JWKS_REFETCH_MIN_INTERVAL_MS;
}

function base64UrlDecode(segment: string): Buffer {
  return Buffer.from(segment.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

/**
 * JWT を検証する関数を作る。正しければクレームを、そうでなければ null を返す。
 * 公開鍵を取得できないときは例外を投げるため、呼び出し側で拒否すること。
 */
export function createJwtVerifier(
  options: JwtVerifierOptions,
): (token: string) => Promise<JwtClaims | null> {
  const { issuer, audience, algorithms, redirect = "error" } = options;
  let cache: { keys: Jwk[]; fetchedAt: number } | null = null;
  let lastForcedAt = 0;
  let lastFailedAt = 0;
  let pending: Promise<Jwk[]> | null = null;

  async function fetchJson(url: string, signal: AbortSignal): Promise<unknown> {
    const res = await fetch(url, { signal, redirect });
    if (!res.ok) throw new Error(`${new URL(url).pathname} returned ${res.status}`);
    return res.json();
  }

  async function discoverJwksUrl(signal: AbortSignal): Promise<string> {
    const url = `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
    const doc = (await fetchJson(url, signal)) as { issuer?: string; jwks_uri?: string };
    if (doc.issuer !== issuer) throw new Error("discovery issuer mismatch");
    const jwksUrl = new URL(doc.jwks_uri ?? "");
    // issuer は https に限っているため、origin の一致で https とホストの両方を確かめられる。
    if (jwksUrl.origin !== new URL(issuer).origin) throw new Error("jwks_uri host mismatch");
    return jwksUrl.href;
  }

  async function loadJwks(): Promise<Jwk[]> {
    const signal = AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS);
    const url = options.jwksUrl ?? (await discoverJwksUrl(signal));
    const body = (await fetchJson(url, signal)) as { keys?: Jwk[] };
    const keys = Array.isArray(body.keys) ? body.keys : [];
    cache = { keys, fetchedAt: Date.now() };
    return keys;
  }

  async function fetchJwks(force: boolean): Promise<Jwk[]> {
    if (!force && cache && Date.now() - cache.fetchedAt < JWKS_TTL_MS) return cache.keys;
    // 同時に来たリクエストは、進行中の 1 回の取得を待つ。
    if (pending) return pending;
    if (Date.now() - lastFailedAt < JWKS_FAILURE_RETRY_MS) {
      throw new Error("JWKS fetch failed recently");
    }
    if (force) {
      if (!isForcedJwksRefetchAllowed(lastForcedAt, Date.now())) return cache?.keys ?? [];
      lastForcedAt = Date.now();
    }
    pending = loadJwks()
      .catch((err: unknown) => {
        // 失敗した強制再取得は回数に数えず、短い間隔のほうで抑える。
        lastFailedAt = Date.now();
        lastForcedAt = 0;
        options.onFetchError?.(err);
        throw err;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  }

  return async (token) => {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [headerSeg, payloadSeg, signatureSeg] = parts as [string, string, string];
    let header: { alg?: string; kid?: string; crit?: unknown };
    let claims: JwtClaims;
    try {
      header = JSON.parse(base64UrlDecode(headerSeg).toString("utf8")) as typeof header;
      claims = JSON.parse(base64UrlDecode(payloadSeg).toString("utf8")) as JwtClaims;
    } catch {
      return null;
    }
    const alg = algorithms.find((name) => name === header.alg);
    if (!alg || !header.kid) return null;
    // 理解できない必須の拡張は拒否する (RFC 7515 4.1.11)。ここで扱う拡張は無い。
    if (header.crit !== undefined) return null;
    if (claims.iss !== issuer) return null;
    const audiences: unknown[] = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(audience)) return null;

    const findKey = (keys: Jwk[]) =>
      keys.find((key) => key.kid === header.kid && isKeyFor(alg, key));
    // 鍵ローテーション直後に備え、未知の kid では再取得する。ただし
    // S-04: 強制再取得は 60 秒に 1 回まで (fetchJwks 側で制限)。
    const jwk = findKey(await fetchJwks(false)) ?? findKey(await fetchJwks(true));
    if (!jwk) return null;
    const key = createPublicKey({ key: jwk, format: "jwk" });
    const signingInput = Buffer.from(`${headerSeg}.${payloadSeg}`, "utf8");
    // JWS の ES256 の署名は DER ではなく r||s の形 (RSA では dsaEncoding は使われない)。
    const verifyKey = { key, dsaEncoding: "ieee-p1363" as const };
    if (!cryptoVerify("sha256", signingInput, verifyKey, base64UrlDecode(signatureSeg))) {
      return null;
    }
    // 期間は最後に照合する。JWKS の取得に時間がかかっても、取得中に
    // 期限切れになったトークンを受理しないため。
    const now = Date.now();
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= now) return null;
    if (claims.nbf !== undefined) {
      if (typeof claims.nbf !== "number" || claims.nbf * 1000 > now + NBF_CLOCK_SKEW_MS) {
        return null;
      }
    }
    return claims;
  };
}

export interface ProxyJwtConfig {
  issuer: string;
  audience: string;
  /** JWT が入るヘッダー (小文字) */
  header: string;
  /** "sub:<値>" か "email:<小文字の値>" */
  allowed: ReadonlySet<string>;
  jwksUrl?: string | undefined;
}

export type ProxyJwtState =
  | { kind: "disabled" }
  | { kind: "misconfigured"; reason: string }
  | { kind: "enabled"; config: ProxyJwtConfig };

const HEADER_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// ほかの意味で使うヘッダー。authorization はサブデバイスと公開 API が使う。
const RESERVED_HEADER =
  /^(?:authorization|cookie|set-cookie|host|origin|referer|user-agent|connection|upgrade|forwarded|te|trailer|transfer-encoding|range|x-real-ip|(?:cf|x-vyline|x-forwarded|proxy|sec|content|accept|if|access-control)-.+|accept)$/;

function isHttpsUrl(value: string): boolean {
  return URL.canParse(value) && new URL(value).protocol === "https:";
}

/** ASCII だけを小文字にする。toLowerCase() は別の文字 (U+212A など) も k などに変えてしまう。 */
function lowerAscii(value: string): string {
  return value.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** "sub:…,email:…" を読む。形の違う値が 1 つでもあれば null。 */
function parseAllowed(value: string): Set<string> | null {
  const allowed = new Set<string>();
  for (const entry of value.split(",").map((part) => part.trim())) {
    if (!entry) continue;
    if (/^sub:./.test(entry)) allowed.add(entry);
    else if (/^email:[^@]+@[^@]+$/.test(entry)) allowed.add(lowerAscii(entry));
    else return null;
  }
  return allowed.size > 0 ? allowed : null;
}

/** 環境変数から状態を決める純粋関数。1 つでも設定されていれば、足りない設定は設定ミスとする。 */
export function resolveProxyJwtState(env: Record<string, string | undefined>): ProxyJwtState {
  const read = (name: string) => env[name]?.trim() ?? "";
  const issuer = read("VYLINE_JWT_ISSUER");
  const audience = read("VYLINE_JWT_AUD");
  const header = read("VYLINE_JWT_HEADER").toLowerCase();
  const allowedList = read("VYLINE_JWT_ALLOWED");
  const jwksUrl = read("VYLINE_JWT_JWKS_URL");
  if (!issuer && !audience && !header && !allowedList && !jwksUrl) return { kind: "disabled" };

  const misconfigured = (reason: string): ProxyJwtState => ({ kind: "misconfigured", reason });
  if (read("VYLINE_CF_ACCESS_TEAM_DOMAIN") || read("VYLINE_CF_ACCESS_AUD")) {
    return misconfigured("VYLINE_JWT_* and VYLINE_CF_ACCESS_* cannot be used together");
  }
  if (!issuer || !audience || !header || !allowedList) {
    return misconfigured(
      "VYLINE_JWT_ISSUER, VYLINE_JWT_AUD, VYLINE_JWT_HEADER and VYLINE_JWT_ALLOWED must all be set",
    );
  }
  if (!HEADER_NAME.test(header) || RESERVED_HEADER.test(header)) {
    return misconfigured("VYLINE_JWT_HEADER is not a usable header name; use a dedicated header");
  }
  if (jwksUrl ? !isHttpsUrl(jwksUrl) : !isHttpsUrl(issuer)) {
    return misconfigured(
      "VYLINE_JWT_JWKS_URL must be an https URL; it can be omitted only when " +
        "VYLINE_JWT_ISSUER is an https URL",
    );
  }
  const allowed = parseAllowed(allowedList);
  if (!allowed) {
    return misconfigured(
      "VYLINE_JWT_ALLOWED must be a comma-separated list of sub:<value> or email:<address>",
    );
  }
  return {
    kind: "enabled",
    config: { issuer, audience, header, allowed, jwksUrl: jwksUrl || undefined },
  };
}

/** 許可した人か。email は、発行元が確認済み (真偽値の true) としたものだけを使う。 */
export function isAllowedIdentity(claims: JwtClaims, allowed: ReadonlySet<string>): boolean {
  if (typeof claims.sub === "string" && allowed.has(`sub:${claims.sub}`)) return true;
  return (
    claims.email_verified === true &&
    typeof claims.email === "string" &&
    allowed.has(`email:${lowerAscii(claims.email)}`)
  );
}
