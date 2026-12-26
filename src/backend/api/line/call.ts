/**
 * api/line/call.ts — BFF (/api/line) ルート: 通話
 *
 * api/line.ts が lineRouter にまとめる。
 */

import { Hono } from "hono";
import type { CallType } from "@vyline/types";
import {
  acquireCallRoute,
  acquireGroupCallRoute,
  getGroupCallStatus,
  startDirectCall,
  stopDirectCall,
  getDirectCallStatus,
  listDirectCalls,
} from "../../service/lineService.js";
import { jsonBody, queryOf } from "../jsonBody.js";
import { handleError } from "./shared.js";

// 画面から送る値の型
type CallStart = { to: string; callType?: CallType };
type CallRequest = {
  to?: string;
  chatMid?: string;
  callType?: CallType;
  kind?: "direct" | "group";
};

export const callRouter = new Hono()
  .post("/:accountId/call/start", jsonBody<CallStart>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{ to: string; callType?: "AUDIO" | "VIDEO" }>();
    if (!body.to) return c.json({ ok: false, error: "to required" }, 400);
    if (body.callType !== undefined && body.callType !== "AUDIO" && body.callType !== "VIDEO")
      return c.json({ ok: false, error: "callType must be AUDIO or VIDEO" }, 400);
    try {
      const session = await startDirectCall(accountId, body.to, body.callType ?? "AUDIO");
      return c.json({ ok: true, session });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/call/end", jsonBody<{ sessionId: string }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{ sessionId: string }>();
    if (!body.sessionId) return c.json({ ok: false, error: "sessionId required" }, 400);
    try {
      await stopDirectCall(accountId, body.sessionId);
      return c.json({ ok: true });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/call/status", queryOf<{ sessionId: string }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const sessionId = c.req.query("sessionId");
    if (!sessionId) return c.json({ ok: false, error: "sessionId required" }, 400);
    const session = await getDirectCallStatus(accountId, sessionId);
    if (!session) return c.json({ ok: false, error: "not found" }, 404);
    return c.json({ ok: true, session });
  })
  .get("/:accountId/call/active", async (c) => {
    const accountId = c.req.param("accountId");
    const sessions = await listDirectCalls(accountId);
    return c.json({ ok: true, sessions });
  })
  // グループ通話状態（通話中バッジ表示用）
  .get("/:accountId/call/group-status", queryOf<{ chatMid: string }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.query("chatMid");
    if (!chatMid) return c.json({ ok: false, error: "chatMid required" }, 400);
    try {
      const status = await getGroupCallStatus(accountId, chatMid);
      return c.json({ ok: true, ...status });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/call", jsonBody<CallRequest>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      to?: string;
      chatMid?: string;
      callType?: "AUDIO" | "VIDEO";
      kind?: "direct" | "group";
    }>();

    const callType = body.callType ?? "AUDIO";
    if (callType !== "AUDIO" && callType !== "VIDEO")
      return c.json({ ok: false, error: "callType must be AUDIO or VIDEO" }, 400);

    try {
      let route;
      if (body.kind === "group" && body.chatMid) {
        route = await acquireGroupCallRoute(accountId, body.chatMid, callType);
      } else if (body.to) {
        route = await acquireCallRoute(accountId, body.to, callType);
      } else {
        return c.json({ ok: false, error: "to or chatMid required" }, 400);
      }
      return c.json({ ok: true, route });
    } catch (err) {
      return handleError(err, c);
    }
  });
