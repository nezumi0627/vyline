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
import { isLanAccessActive } from "./lanSubdeviceAuth.js";
import {
  Account,
  createRoute,
  createRouter,
  errors,
  fail,
  jsonBody,
  object,
  ok,
  okWith,
  oneOf,
  optional,
  success,
  typed,
  z,
  type Result,
} from "./openapi.js";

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

const router = createRouter();
router.use("*", async (c, next) => {
  if (!isLanAccessEnabled() || c.req.header("x-vyline-local-request") === "1") return next();

  const auth = c.req.header("authorization") ?? "";
  const session = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const installationId = c.req.header("x-vyline-installation-id");
  const device = await getSubdeviceSession(session, installationId);
  if (!device) {
    return fail(c, 401, "subdevice authentication required");
  }
  if (accountIdFromPath(c.req.path) !== device.accountId) {
    return fail(c, 403, "subdevice account mismatch");
  }
  return next();
});

export const agentIRouter = router
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/chat",
      operationId: "askAgentI",
      summary: "Agent i に質問する",
      tags: ["agent-i"],
      request: {
        params: Account,
        body: jsonBody({
          prompt: z
            .string()
            .regex(/\S/, "prompt is required")
            .max(agentILimits.MAX_PROMPT_LENGTH, "prompt is too long"),
          history: optional(
            z.array(object({ role: z.enum(["user", "assistant"]), text: z.string() })),
          ),
          authMode: oneOf(["anonymous", "authenticated"]),
        }),
      },
      responses: { 200: okWith<Result<typeof askAgentI>>("回答"), ...errors },
    }),
    async (c) => {
      const { accountId } = c.req.valid("param");
      const body = c.req.valid("json");
      const history = body.history
        ?.slice(-agentILimits.MAX_CONTEXT_ITEMS)
        .map(({ role, text }) => ({ role, text: text.slice(0, agentILimits.MAX_CONTEXT_TEXT) }));
      try {
        const result = await askAgentI(accountId, body.prompt, history, body.authMode);
        return success(c, { ...result });
      } catch (error) {
        log.warn({ err: error, accountId }, "agent i upstream request failed");
        return fail(c, 502, "upstream service unavailable");
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/credentials",
      operationId: "getAgentICredentials",
      summary: "Yahoo Cookie を設定済みか確かめる",
      tags: ["agent-i"],
      request: { params: Account },
      responses: { 200: ok("設定の有無", { yahooCookieConfigured: z.boolean() }), ...errors },
    }),
    (c) => {
      return success(c, {
        yahooCookieConfigured: hasAgentIYahooCookie(c.req.valid("param").accountId),
      });
    },
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/{accountId}/credentials",
      operationId: "setAgentICredentials",
      summary: "Yahoo Cookie を設定",
      tags: ["agent-i"],
      request: {
        params: Account,
        body: jsonBody({ yahooCookie: z.string("Yahoo Cookieを入力してください") }),
      },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const { accountId } = c.req.valid("param");
      const body = c.req.valid("json");
      try {
        setAgentIYahooCookie(accountId, body.yahooCookie);
        return success(c);
      } catch (error) {
        return fail(
          c,
          400,
          error instanceof Error ? error.message : "Cookieを保存できませんでした",
        );
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/credentials",
      operationId: "clearAgentICredentials",
      summary: "Yahoo Cookie を消す",
      tags: ["agent-i"],
      request: { params: Account },
      responses: { 200: ok("結果"), ...errors },
    }),
    (c) => {
      clearAgentIYahooCookie(c.req.valid("param").accountId);
      return success(c);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/history",
      operationId: "getAgentIHistory",
      summary: "Agent i との会話の履歴",
      tags: ["agent-i"],
      request: { params: Account },
      responses: { 200: ok("履歴", { history: z.array(typed<AgentIHistoryItem>()) }), ...errors },
    }),
    (c) => {
      return success(c, { history: getAgentIHistory(c.req.valid("param").accountId) });
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/session",
      operationId: "resetAgentISession",
      summary: "Agent i との会話を終える",
      tags: ["agent-i"],
      request: { params: Account },
      responses: { 200: ok("結果"), ...errors },
    }),
    (c) => {
      resetAgentISession(c.req.valid("param").accountId);
      return success(c);
    },
  );
