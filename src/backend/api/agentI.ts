import { Hono } from "hono";
import { childLogger } from "../logger.js";
import {
  agentILimits,
  askAgentI,
  clearAgentIYahooCookie,
  hasAgentIYahooCookie,
  getAgentIHistory,
  resetAgentISession,
  setAgentIYahooCookie,
  type AgentIHistoryItem,
} from "../service/agentIService.js";
import { getSubdeviceSession } from "../storage/subdeviceStore.js";
import { jsonBody } from "./jsonBody.js";
import { isLanAccessActive } from "./lanSubdeviceAuth.js";

const log = childLogger("bff:agent-i");

function isLanAccessEnabled() {
  return isLanAccessActive();
}

function accountIdFromPath(path: string): string {
  const match = path.match(/\/([^/]+)\/(?:chat|history|session|credentials)$/);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return "";
  }
}

function validHistory(value: unknown): AgentIHistoryItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(-agentILimits.MAX_CONTEXT_ITEMS)
    .filter((item): item is { role: "user" | "assistant"; text: string } => {
      if (!item || typeof item !== "object") return false;
      const candidate = item as Record<string, unknown>;
      return (
        (candidate.role === "user" || candidate.role === "assistant") &&
        typeof candidate.text === "string"
      );
    })
    .map((item) => ({ role: item.role, text: item.text.slice(0, agentILimits.MAX_CONTEXT_TEXT) }));
}

export const agentIRouter = new Hono()
  .use("*", async (c, next) => {
    if (!isLanAccessEnabled() || c.req.header("x-vyline-local-request") === "1") return next();

    const auth = c.req.header("authorization") ?? "";
    const session = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const installationId = c.req.header("x-vyline-installation-id");
    const device = await getSubdeviceSession(session, installationId);
    if (!device) {
      return c.json({ ok: false, error: "subdevice authentication required" }, 401);
    }
    if (accountIdFromPath(c.req.path) !== device.accountId) {
      return c.json({ ok: false, error: "subdevice account mismatch" }, 403);
    }
    return next();
  })
  .post(
    "/:accountId/chat",
    jsonBody<{
      prompt: string;
      history?: AgentIHistoryItem[] | undefined;
      authMode?: "anonymous" | "authenticated" | undefined;
    }>(),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = await c.req
        .json<{ prompt?: unknown; history?: unknown; authMode?: unknown }>()
        .catch(() => null);
      if (!body || typeof body.prompt !== "string" || !body.prompt.trim()) {
        return c.json({ ok: false, error: "prompt is required" }, 400);
      }
      if (body.prompt.length > agentILimits.MAX_PROMPT_LENGTH) {
        return c.json({ ok: false, error: "prompt is too long" }, 422);
      }
      const authMode = body.authMode === "authenticated" ? "authenticated" : "anonymous";
      try {
        const result = await askAgentI(
          accountId,
          body.prompt,
          validHistory(body.history),
          authMode,
        );
        return c.json({ ok: true, ...result });
      } catch (error) {
        log.warn({ err: error, accountId }, "agent i upstream request failed");
        return c.json({ ok: false, error: "upstream service unavailable" }, 502);
      }
    },
  )
  .get("/:accountId/credentials", (c) => {
    return c.json({
      ok: true,
      yahooCookieConfigured: hasAgentIYahooCookie(c.req.param("accountId")),
    });
  })
  .put("/:accountId/credentials", jsonBody<{ yahooCookie: string }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{ yahooCookie?: unknown }>().catch(() => null);
    if (!body || typeof body.yahooCookie !== "string") {
      return c.json({ ok: false, error: "Yahoo Cookieを入力してください" }, 400);
    }
    try {
      setAgentIYahooCookie(accountId, body.yahooCookie);
      return c.json({ ok: true });
    } catch (error) {
      return c.json(
        {
          ok: false,
          error: error instanceof Error ? error.message : "Cookieを保存できませんでした",
        },
        400,
      );
    }
  })
  .delete("/:accountId/credentials", (c) => {
    clearAgentIYahooCookie(c.req.param("accountId"));
    return c.json({ ok: true });
  })
  .get("/:accountId/history", (c) => {
    return c.json({ ok: true, history: getAgentIHistory(c.req.param("accountId")) });
  })
  .delete("/:accountId/session", (c) => {
    resetAgentISession(c.req.param("accountId"));
    return c.json({ ok: true });
  });
