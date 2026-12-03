/**
 * api/tokenAuth.ts — 公開 API (/v1) と MCP over HTTP (/mcp) で共有する
 * Bearer トークン認証・スコープ/アカウント確認・レート制限。
 *
 * 以前は同じ実装が api/public.ts と api/mcp.ts に複製されていた。ここへ
 * 一本化したことで、レート制限は両入口で合算される (トークンあたり
 * 300 リクエスト/分)。
 */

import type { Context } from "hono";
import { tokenAllowsAccount, validateToken } from "../storage/apiTokenStore.js";
import type { ApiToken } from "../storage/apiTokenStore.js";

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 300;
const RATE_LIMIT_MAX_KEYS = 4_096;
const rateWindows = new Map<string, { startedAt: number; count: number }>();

function pruneRateWindows(now: number): void {
  if (rateWindows.size <= RATE_LIMIT_MAX_KEYS) return;
  for (const [key, window] of rateWindows) {
    if (now - window.startedAt >= RATE_LIMIT_WINDOW_MS) rateWindows.delete(key);
  }
  if (rateWindows.size <= RATE_LIMIT_MAX_KEYS) return;
  const oldest = [...rateWindows.entries()]
    .sort(([, left], [, right]) => left.startedAt - right.startedAt)
    .slice(0, rateWindows.size - RATE_LIMIT_MAX_KEYS);
  for (const [key] of oldest) rateWindows.delete(key);
}

/** Bearer トークンの検証だけを行う (レート制限は消費しない)。失敗時は Response を返す */
export async function authenticateApiToken(
  c: Context<any>,
): Promise<{ token: ApiToken; tokenStr: string } | Response> {
  const auth = c.req.header("authorization") ?? "";
  const tokenStr = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!tokenStr) {
    return c.json({ ok: false, error: "Authorization required" }, 401);
  }
  const apiToken = await validateToken(tokenStr);
  if (!apiToken) {
    return c.json({ ok: false, error: "Invalid or revoked token" }, 401);
  }
  return { token: apiToken, tokenStr };
}

/** トークンのレート制限を1回分消費する。超過時は 429 Response、問題なければ null */
export function consumeRateLimit(c: Context<any>, apiToken: ApiToken): Response | null {
  const rateKey = apiToken.tokenHash ?? apiToken.name;
  const now = Date.now();
  pruneRateWindows(now);
  const current = rateWindows.get(rateKey);
  if (!current || now - current.startedAt >= RATE_LIMIT_WINDOW_MS) {
    rateWindows.set(rateKey, { startedAt: now, count: 1 });
    return null;
  }
  current.count += 1;
  if (current.count > RATE_LIMIT_MAX_REQUESTS) {
    c.header(
      "Retry-After",
      String(Math.max(1, Math.ceil((RATE_LIMIT_WINDOW_MS - (now - current.startedAt)) / 1000))),
    );
    return c.json({ ok: false, error: "rate limit exceeded" }, 429);
  }
  return null;
}

/** Bearer トークン認証 + レート制限。失敗時は Response を返す */
export async function requireApiToken(
  c: Context<any>,
): Promise<{ token: ApiToken; tokenStr: string } | Response> {
  const auth = await authenticateApiToken(c);
  if (auth instanceof Response) return auth;
  const limited = consumeRateLimit(c, auth.token);
  if (limited) return limited;
  return auth;
}

/** トークンのスコープ確認。失敗時は Response を返す */
export function requireScope(
  c: Context<any>,
  token: ApiToken,
  scope: "read" | "write",
): true | Response {
  if (!token.scopes.includes(scope))
    return c.json({ ok: false, error: `token requires ${scope} scope` }, 403);
  return true;
}

/** トークンのアカウント allowlist 確認。失敗時は Response を返す */
export function requireAccount(
  c: Context<any>,
  token: ApiToken,
  accountId: string,
): true | Response {
  if (!tokenAllowsAccount(token, accountId)) {
    return c.json({ ok: false, error: "token is not authorized for this account" }, 403);
  }
  return true;
}
