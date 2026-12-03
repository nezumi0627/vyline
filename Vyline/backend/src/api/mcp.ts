/**
 * api/mcp.ts — Vyline MCP over Streamable HTTP (/mcp)
 *
 * stdio 版 (src/mcp.ts) と同じ読み取り専用ツールを、公開 API (/v1) と同じ
 * Bearer トークンで HTTP 配信する。トークンの read スコープとアカウント
 * allowlist がそのまま MCP 側の制限になる。
 */

import { createMcpHandler } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import type { Context } from "hono";
import { childLogger } from "../logger.js";
import { createVylineMcpServer } from "../mcp/server.js";
import { validateToken } from "../storage/apiTokenStore.js";
import type { ApiToken } from "../storage/apiTokenStore.js";

const log = childLogger("mcp-http");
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

/** Bearer トークン認証 + read スコープ + レート制限。失敗時は Response を返す */
async function requireToken(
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
  if (!apiToken.scopes.includes("read")) {
    return c.json({ ok: false, error: "token requires read scope" }, 403);
  }
  const rateKey = apiToken.tokenHash ?? apiToken.name;
  const now = Date.now();
  pruneRateWindows(now);
  const current = rateWindows.get(rateKey);
  if (!current || now - current.startedAt >= RATE_LIMIT_WINDOW_MS) {
    rateWindows.set(rateKey, { startedAt: now, count: 1 });
  } else {
    current.count += 1;
    if (current.count > RATE_LIMIT_MAX_REQUESTS) {
      c.header(
        "Retry-After",
        String(Math.max(1, Math.ceil((RATE_LIMIT_WINDOW_MS - (now - current.startedAt)) / 1000))),
      );
      return c.json({ ok: false, error: "rate limit exceeded" }, 429);
    }
  }
  return { token: apiToken, tokenStr };
}

// バックエンド本体 (index.ts) と同じ VYLINE_CORS_ORIGIN の解釈:
// カンマ区切りを分割・整形し、未設定時は開発用オリジンを許可する。
const CORS_ORIGIN = process.env.VYLINE_CORS_ORIGIN ?? "http://localhost:5173";
const CORS_ORIGINS = new Set(
  CORS_ORIGIN.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);

/**
 * ブラウザからの呼び出しを同一ホスト (または CORS 許可オリジン) に限る。
 * Origin の無い通常の MCP クライアントはそのまま通す (DNS リバインディング対策)。
 */
function originAllowed(c: Context<any>): boolean {
  const origin = c.req.header("origin");
  if (!origin) return true;
  if (CORS_ORIGINS.has(origin)) return true;
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  const host = c.req.header("host");
  return host !== undefined && originUrl.host === host;
}

const handler = createMcpHandler(
  (ctx) => {
    const extra = ctx.authInfo?.extra;
    const accountIds =
      extra && Array.isArray(extra.accountIds) ? (extra.accountIds as string[]) : undefined;
    return createVylineMcpServer({ allowedAccountIds: accountIds });
  },
  {
    legacy: "stateless",
    responseMode: "json",
    onerror: (error) => log.error(`MCP HTTP handler error: ${error.message}`),
  },
);

export const mcpRouter = new Hono();

mcpRouter.all("/", async (c) => {
  const auth = await requireToken(c);
  if (auth instanceof Response) return auth;
  if (!originAllowed(c)) {
    return c.json({ ok: false, error: "origin not allowed" }, 403);
  }
  return handler.fetch(c.req.raw, {
    authInfo: {
      token: auth.tokenStr,
      clientId: auth.token.name,
      scopes: auth.token.scopes,
      extra: { accountIds: auth.token.accountIds },
    },
  });
});
