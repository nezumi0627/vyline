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
import { authenticateApiToken, consumeRateLimit, requireScope } from "./tokenAuth.js";

const log = childLogger("mcp-http");

// Bearer トークン認証とレート制限は api/tokenAuth.ts に共通化した
// (公開 API /v1 と合算で効く)。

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
  const auth = await authenticateApiToken(c);
  if (auth instanceof Response) return auth;
  // スコープ不足はレート制限を消費せずに 403 で返す (従来の /mcp の挙動)。
  const permission = requireScope(c, auth.token, "read");
  if (permission instanceof Response) return permission;
  const limited = consumeRateLimit(c, auth.token);
  if (limited) return limited;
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
