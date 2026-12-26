/**
 * api/public.ts — Vyline 公開 REST API (/v1/)
 *
 * Bearer トークン認証付き。外部ツールやスクリプトから Vyline を操作するための
 * セルフホスト向け REST API。
 *
 * トークン管理（POST/GET/DELETE /v1/tokens）は VYLINE_API_ADMIN_SECRET で保護。
 */

import { createHash, timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import { childLogger } from "../logger.js";
import {
  listTokens,
  createToken,
  revokeToken,
  tokenAllowsAccount,
  type ApiToken,
} from "../storage/apiTokenStore.js";
import { requireAccount, requireApiToken, requireScope } from "./tokenAuth.js";
import { listAccounts as listLineAccounts } from "../line/clientManager.js";
import {
  fetchChats,
  fetchMessages,
  sendMessage,
  pollTalkEvents,
  NotLoggedInError,
} from "../service/lineService.js";
import {
  Account,
  AccountChat,
  array,
  createRoute,
  createRouter,
  errors,
  fail,
  failure,
  flag,
  integer,
  jsonBody,
  object,
  ok,
  optional,
  param,
  queryText,
  required,
  success,
  z,
} from "./openapi.js";

const log = childLogger("public-api");

export const publicRouter = createRouter();

// ─── 認証ヘルパー ──────────────────────────────────

// Bearer トークン認証・スコープ/アカウント確認・レート制限は
// api/tokenAuth.ts に共通化した (MCP over HTTP と合算で効く)。

/** 秘密情報の定数時間比較（長さの違いを吸収するためハッシュ同士で比べる）。 */
function secretEquals(a: string, b: string): boolean {
  const da = createHash("sha256").update(a, "utf8").digest();
  const db = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(da, db);
}

const requireAdmin: MiddlewareHandler = async (c, next) => {
  const adminSecret = process.env.VYLINE_API_ADMIN_SECRET;
  if (!adminSecret) return fail(c, 503, "Admin API not configured (set VYLINE_API_ADMIN_SECRET)");
  const auth = c.req.header("authorization") ?? "";
  const secret = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!secretEquals(secret, adminSecret)) {
    c.header("WWW-Authenticate", "Bearer");
    return fail(c, 401, "Invalid admin secret");
  }
  return next();
};

/** Bearer トークンと、そのスコープ・アカウントを確かめる。 */
const requireToken = (scope: "read" | "write") =>
  createMiddleware<{ Variables: { token: ApiToken } }>(async (c, next) => {
    const auth = await requireApiToken(c);
    if (auth instanceof Response) return auth;
    const permission = requireScope(c, auth.token, scope);
    if (permission instanceof Response) return permission;
    const accountId = c.req.param("accountId");
    if (accountId !== undefined) {
      const accountPermission = requireAccount(c, auth.token, accountId);
      if (accountPermission instanceof Response) return accountPermission;
    }
    c.set("token", auth.token);
    return next();
  });

/** エラーを共通 JSON レスポンスに変換 */
function handlePublicError(err: unknown, c: Context) {
  if (err instanceof NotLoggedInError) {
    return fail(c, 404, "account not found or not logged in");
  }
  const message = err instanceof Error ? err.message : String(err);
  const isTimeout =
    message.includes("timed out") ||
    message.includes("Timeout") ||
    (err instanceof Error && err.name === "TimeoutError");
  if (isTimeout) {
    return fail(c, 504, "timeout");
  }
  const isNetwork = /connection|connect|ECONN|ENET|ETIMEDOUT|Unable to connect/i.test(message);
  if (isNetwork) {
    log.warn({ err: message }, "public api network error");
    return fail(c, 502, "upstream service unavailable");
  }
  log.error({ err }, "public api error");
  return fail(c, 500, "internal server error");
}

// ─── 仕様 ─────────────────────────────────────────

publicRouter.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "vyl_<base64url>",
});
publicRouter.openAPIRegistry.registerComponent("securitySchemes", "adminSecret", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "<VYLINE_API_ADMIN_SECRET>",
});
const withToken = (scope: "read" | "write") => ({
  security: [{ bearerAuth: [] }],
  middleware: requireToken(scope),
});
const withAdmin = { security: [{ adminSecret: [] }], middleware: requireAdmin };
const unauthorized = { 401: failure("認証エラー") };
const noAccount = { ...unauthorized, 404: failure("アカウントが見つからない") };
const adminErrors = {
  401: failure("管理者認証エラー"),
  503: failure("管理 API が未設定（VYLINE_API_ADMIN_SECRET 未設定）"),
};
const invalid = { 400: failure("バリデーションエラー") };

const Chat = z
  .object({
    mid: z.string(),
    name: z.string(),
    kind: z.enum(["direct", "group", "room", "unknown"]),
    unreadCount: z.int().optional(),
    thumbnailUrl: z.string().optional(),
  })
  .openapi("Chat");
const Message = z
  .object({
    id: z.string(),
    from: z.string(),
    to: z.string(),
    text: z.string().nullable(),
    createdTime: z.int().openapi({ description: "Unix timestamp (ms)" }),
    contentType: z.string(),
  })
  .openapi("Message");
const PollResult = z
  .object({
    cursor: z.int().openapi({ description: "次回 poll に使うカーソル値" }),
    events: z.array(
      z.object({
        kind: z.string().openapi({
          enum: [
            "message",
            "revoke",
            "read",
            "reaction",
            "call:incoming",
            "call:end",
            "call:cancel",
            "membership",
            "chat:update",
            "announce",
          ],
        }),
        chatMid: z.string().optional(),
        seq: z.int().optional(),
      }),
    ),
    reset: z.boolean().openapi({ description: "カーソルがリセットされた場合 true" }),
    seq: z.int(),
  })
  .openapi("PollResult");
const accountIds = z.array(z.string()).openapi({
  description: "このトークンで操作を許可するVylineアカウントIDのallowlist",
  example: ["main"],
  minItems: 1,
  maxItems: 32,
});
const ApiTokenInfo = z
  .object({
    name: z.string().openapi({ description: "トークン識別名" }),
    scopes: z.array(z.string()).openapi({ example: ["read", "write"] }),
    accountIds,
    createdAt: z.string().openapi({ format: "date-time" }),
    lastUsedAt: z.string().openapi({ format: "date-time" }).optional(),
    token: z
      .string()
      .openapi({
        description:
          "APIトークン値（vyl_ プレフィックス + 32-byteランダム値のbase64url）。作成時のみ返却",
        example: "vyl_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ABCDE",
      })
      .optional(),
  })
  .openapi("ApiToken");

// ─── アカウント一覧 ───────────────────────────────

/** GET /v1/accounts — ログイン中アカウント一覧 */
publicRouter.openapi(
  createRoute({
    method: "get",
    path: "/accounts",
    operationId: "listAccounts",
    summary: "ログイン中アカウント一覧",
    ...withToken("read"),
    responses: {
      200: ok("アカウントリスト", { accounts: z.array(z.object({ accountId: z.string() })) }),
      ...unauthorized,
      ...errors,
    },
  }),
  async (c) => {
    const accounts = listLineAccounts()
      .filter((accountId) => tokenAllowsAccount(c.var.token, accountId))
      .map((accountId) => ({ accountId }));
    return success(c, { accounts });
  },
);

// ─── チャット ─────────────────────────────────────

/** GET /v1/accounts/:accountId/getMessageBoxes — チャット一覧 */
publicRouter.openapi(
  createRoute({
    method: "get",
    path: "/accounts/{accountId}/getMessageBoxes",
    operationId: "getMessageBoxes",
    summary: "チャット一覧取得",
    ...withToken("read"),
    request: {
      params: Account,
      query: object({ light: flag("軽量モード（メッセージ履歴なし）", ["1", "true"]) }),
    },
    responses: { 200: ok("チャットリスト", { data: z.array(Chat) }), ...noAccount, ...errors },
  }),
  async (c) => {
    const { accountId } = c.req.valid("param");
    const { light } = c.req.valid("query");

    try {
      const chats = await fetchChats(accountId, { light });
      return success(c, { data: chats });
    } catch (err) {
      return handlePublicError(err, c);
    }
  },
);

// ─── メッセージ ───────────────────────────────────

/** GET /v1/accounts/:accountId/getPreviousMessagesV2WithRequest/:chatMid — メッセージ履歴 */
publicRouter.openapi(
  createRoute({
    method: "get",
    path: "/accounts/{accountId}/getPreviousMessagesV2WithRequest/{chatMid}",
    operationId: "getPreviousMessagesV2WithRequest",
    summary: "メッセージ履歴取得",
    ...withToken("read"),
    request: {
      params: AccountChat,
      query: object({
        limit: integer(20, "件数 (1〜100)"),
        before: queryText("このメッセージID以前を取得（ページネーション）"),
      }),
    },
    responses: {
      200: ok("メッセージリスト", {
        data: z.array(Message),
        hasMore: z.boolean(),
        timedOut: z.boolean().optional(),
      }),
      ...noAccount,
      ...errors,
    },
  }),
  async (c) => {
    const { accountId, chatMid } = c.req.valid("param");
    const query = c.req.valid("query");
    const limit = Math.min(Math.max(1, query.limit), 100);

    try {
      const messages = await fetchMessages(
        accountId,
        chatMid,
        limit,
        query.before ? { beforeMessageId: query.before } : {},
      );
      return success(c, { data: messages, hasMore: messages.length >= limit });
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.includes("timed out") || err.name === "TimeoutError")
      ) {
        return success(c, { data: [], hasMore: false, timedOut: true });
      }
      return handlePublicError(err, c);
    }
  },
);

/** POST /v1/accounts/:accountId/sendMessage/:chatMid — メッセージ送信 */
publicRouter.openapi(
  createRoute({
    method: "post",
    path: "/accounts/{accountId}/sendMessage/{chatMid}",
    operationId: "sendMessage",
    summary: "テキストメッセージ送信",
    ...withToken("write"),
    request: {
      params: AccountChat,
      body: jsonBody({ text: required().openapi({ description: "送信するテキスト" }) }),
    },
    responses: {
      200: ok("送信成功", { data: Message.nullable() }),
      ...invalid,
      ...noAccount,
      ...errors,
    },
  }),
  async (c) => {
    const { accountId, chatMid } = c.req.valid("param");

    try {
      // 非対話の自動化面: 確認ダイアログを出せないため平文フォールバックを明示許可する。
      const { message } = await sendMessage(accountId, chatMid, c.req.valid("json").text, {
        allowPlain: true,
      });
      return success(c, { data: message ?? null });
    } catch (err) {
      return handlePublicError(err, c);
    }
  },
);

// ─── イベントポーリング ───────────────────────────

/** GET /v1/accounts/:accountId/fetchOperations — Talk Push バッファから新着取得 */
publicRouter.openapi(
  createRoute({
    method: "get",
    path: "/accounts/{accountId}/fetchOperations",
    operationId: "fetchOperations",
    summary: "イベントポーリング（Talk Push バッファから取得）",
    ...withToken("read"),
    request: {
      params: Account,
      query: object({ cursor: integer(0, "前回レスポンスの cursor 値（初回は 0）") }),
    },
    responses: { 200: ok("イベントリスト", { data: PollResult }), ...noAccount, ...errors },
  }),
  async (c) => {
    const { accountId } = c.req.valid("param");
    const { cursor } = c.req.valid("query");

    try {
      const { cursor: next, events, reset, seq } = await pollTalkEvents(accountId, cursor);
      return success(c, { data: { cursor: next, events, reset, seq } });
    } catch (err) {
      return handlePublicError(err, c);
    }
  },
);

// ─── トークン管理（管理者のみ）────────────────────

/** GET /v1/tokens — APIトークン一覧 */
publicRouter.openapi(
  createRoute({
    method: "get",
    path: "/tokens",
    operationId: "listApiTokens",
    summary: "APIトークン一覧（管理者のみ）",
    ...withAdmin,
    responses: {
      200: ok("トークンリスト", { data: z.array(ApiTokenInfo) }),
      ...adminErrors,
      ...errors,
    },
  }),
  async (c) => {
    const tokens = await listTokens();
    const data = tokens.map(({ name, scopes, accountIds, createdAt, lastUsedAt }) => ({
      name,
      scopes,
      accountIds,
      createdAt,
      ...(lastUsedAt && { lastUsedAt }),
    }));
    return success(c, { data });
  },
);

/** POST /v1/tokens — APIトークン作成 */
publicRouter.openapi(
  createRoute({
    method: "post",
    path: "/tokens",
    operationId: "createApiToken",
    summary: "APIトークン作成（管理者のみ）",
    ...withAdmin,
    request: {
      body: jsonBody({
        name: required().openapi({ description: "トークン識別名" }),
        accountIds: array(z.string()).openapi({
          description: "このトークンに許可するVylineアカウントID。最低1件必須",
          example: ["main"],
          maxItems: 32,
        }),
        scopes: optional(z.array(z.string()).openapi({ default: ["read", "write"] })),
      }),
    },
    responses: {
      201: ok("作成されたトークン（token 値はこの一度のみ返却）", { data: ApiTokenInfo }),
      ...invalid,
      ...adminErrors,
      ...errors,
    },
  }),
  async (c) => {
    const body = c.req.valid("json");

    try {
      const token = await createToken(body.name, body.accountIds, body.scopes);
      return success(c, { data: token }, 201);
    } catch (err) {
      log.error({ err }, "failed to create token");
      return fail(c, 500, "failed to create token");
    }
  },
);

/** DELETE /v1/tokens/:token — APIトークン削除 */
publicRouter.openapi(
  createRoute({
    method: "delete",
    path: "/tokens/{token}",
    operationId: "revokeApiToken",
    summary: "APIトークン削除（管理者のみ）",
    ...withAdmin,
    request: { params: z.object({ token: param("削除するトークン値（vyl_... 形式）") }) },
    responses: {
      200: ok("削除成功"),
      ...adminErrors,
      404: failure("トークンが見つからない"),
      ...errors,
    },
  }),
  async (c) => {
    const { token } = c.req.valid("param");
    try {
      const revoked = await revokeToken(token);
      if (!revoked) {
        return fail(c, 404, "token not found");
      }
      return success(c);
    } catch (err) {
      log.error({ err }, "failed to revoke token");
      return fail(c, 500, "failed to revoke token");
    }
  },
);
