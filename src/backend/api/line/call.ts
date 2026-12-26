/**
 * api/line/call.ts — BFF (/api/line) ルート: 通話
 *
 * api/line.ts が lineRouter にまとめる。
 */

import {
  acquireCallRoute,
  acquireGroupCallRoute,
  getGroupCallStatus,
  startDirectCall,
  stopDirectCall,
  getDirectCallStatus,
  listDirectCalls,
} from "../../service/lineService.js";
import { handleError } from "./shared.js";
import {
  Account,
  createRoute,
  createRouter,
  errors,
  fail,
  failure,
  jsonBody,
  object,
  ok,
  okWith,
  oneOf,
  optional,
  required,
  success,
  typed,
  z,
  type Result,
} from "../openapi.js";

const callType = z
  .enum(["AUDIO", "VIDEO"], "must be AUDIO or VIDEO")
  .openapi({ description: "省くと AUDIO" });

export const callRouter = createRouter()
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/call/start",
      operationId: "startCall",
      summary: "通話開始",
      description: "1:1通話セッション開始。映像は callType=VIDEO と media=video WebSocket を使用",
      tags: ["calls"],
      request: {
        params: Account,
        body: jsonBody({ to: required(), callType: callType.optional() }),
      },
      responses: {
        200: ok("通話セッション。VIDEO時は video.available=true", {
          session: typed<Result<typeof startDirectCall>>(),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const session = await startDirectCall(accountId, body.to, body.callType ?? "AUDIO");
        return success(c, { session });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/call/end",
      operationId: "endCall",
      summary: "通話終了",
      tags: ["calls"],
      request: { params: Account, body: jsonBody({ sessionId: required() }) },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        await stopDirectCall(accountId, body.sessionId);
        return success(c);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/call/status",
      operationId: "getCallStatus",
      summary: "通話ステータス取得",
      description: "Vyline 拡張",
      tags: ["calls"],
      request: { params: Account, query: object({ sessionId: required() }) },
      responses: {
        200: ok("ステータス", {
          session: typed<NonNullable<Result<typeof getDirectCallStatus>>>(),
        }),
        404: failure("通話がない"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { sessionId } = c.req.valid("query");
      const session = await getDirectCallStatus(accountId, sessionId);
      if (!session) return fail(c, 404, "not found");
      return success(c, { session });
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/call/active",
      operationId: "getActiveCall",
      summary: "アクティブ通話取得",
      description: "Vyline 拡張",
      tags: ["calls"],
      request: { params: Account },
      responses: {
        200: ok("通話", { sessions: z.array(typed<Result<typeof listDirectCalls>[number]>()) }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const sessions = await listDirectCalls(accountId);
      return success(c, { sessions });
    },
  )
  // グループ通話状態（通話中バッジ表示用）
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/call/group-status",
      operationId: "getGroupCallStatus",
      summary: "グループ通話ステータス取得",
      tags: ["calls"],
      request: { params: Account, query: object({ chatMid: required() }) },
      responses: { 200: okWith<Result<typeof getGroupCallStatus>>("ステータス"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { chatMid } = c.req.valid("query");
      try {
        const status = await getGroupCallStatus(accountId, chatMid);
        return success(c, { ...status });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/call",
      operationId: "acquireCallRouteLegacy",
      summary: "通話ルート確保（互換 API）",
      description: "direct は to、group は kind=group と chatMid を指定する",
      tags: ["calls"],
      request: {
        params: Account,
        body: jsonBody({
          to: optional(z.string()),
          chatMid: optional(z.string()),
          callType: optional(callType),
          kind: oneOf(["direct", "group"]),
        }),
      },
      responses: {
        200: ok("{ ok, route }", {
          route: typed<Result<typeof acquireCallRoute> | Result<typeof acquireGroupCallRoute>>(),
        }),
        400: failure("to または chatMid が不足"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");

      const callType = body.callType ?? "AUDIO";

      try {
        let route;
        if (body.kind === "group" && body.chatMid) {
          route = await acquireGroupCallRoute(accountId, body.chatMid, callType);
        } else if (body.to) {
          route = await acquireCallRoute(accountId, body.to, callType);
        } else {
          return fail(c, 400, "to or chatMid required");
        }
        return success(c, { route });
      } catch (err) {
        return handleError(err, c);
      }
    },
  );
