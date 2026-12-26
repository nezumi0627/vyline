/**
 * api/routes.ts — 画面用 API (BFF) のルーターをまとめる。
 *
 * サーバー (index.ts) と仕様 (spec.ts) の両方が使う。ここではサーバーを起動しない。
 * 素の /auth・/line などは廃止し、/api の下だけで受ける。
 */
import { accountSettingsRouter } from "./accountSettings.js";
import { agentIRouter } from "./agentI.js";
import { authRouter } from "./auth.js";
import { cdnRouter } from "./cdn.js";
import { debugRouter } from "./debug.js";
import { diagnosticsRouter } from "./diagnostics.js";
import { handoffRouter } from "./handoff.js";
import { lineRouter } from "./lineMediaCompat.js";
import { Account, createRoute, createRouter, ok, success, z } from "./openapi.js";
import { pluginsApi } from "./plugins.js";
import { pushRouter } from "./push.js";
import { subdeviceRouter } from "./subdevices.js";
import { updaterRouter } from "./updater.js";

export const statusRouter = createRouter();
statusRouter.openapi(
  createRoute({
    method: "get",
    path: "/healthz",
    operationId: "healthz",
    summary: "ヘルスチェック",
    tags: ["session"],
    responses: { 200: ok("結果", { status: z.string() }) },
  }),
  (c) => success(c, { status: "ready" }),
);
statusRouter.openapi(
  createRoute({
    method: "get",
    path: "/api/v1/status",
    operationId: "getStatus",
    summary: "起動時間と版",
    tags: ["session"],
    responses: {
      200: ok("状態", { status: z.string(), uptimeSec: z.number(), version: z.string() }),
    },
  }),
  (c) =>
    success(c, {
      status: "ready",
      uptimeSec: Math.floor(performance.now() / 1000),
      version: process.env.npm_package_version ?? "dev",
    }),
);

export const bffRouter = createRouter();
bffRouter.route("/api/auth", authRouter);
bffRouter.route("/api/auth/subdevices", subdeviceRouter);
bffRouter.route("/api/line", lineRouter);
bffRouter.route("/api/beta/agent-i", agentIRouter);
bffRouter.route("/api/debug", debugRouter);
bffRouter.route("/api/cdn", cdnRouter);
bffRouter.route("/api/settings/accounts", accountSettingsRouter);
bffRouter.route("/api/handoff", handoffRouter);
bffRouter.route("/api/diagnostics", diagnosticsRouter);
bffRouter.route("/api/updater", updaterRouter);
bffRouter.route("/api/push", pushRouter);
bffRouter.route("/api/plugins", pluginsApi);

// 通話 WebSocket だけは例外で、index.ts が Hono の外で受ける。
bffRouter.openAPIRegistry.registerPath({
  method: "get",
  path: "/line/{accountId}/call/ws",
  operationId: "connectCallWebSocket",
  summary: "通話 PCM ブリッジ WebSocket",
  description: "Vyline 拡張。Swagger UI からは接続不可（WebSocket 専用）",
  tags: ["calls"],
  request: {
    params: Account,
    query: z.object({
      sessionId: z.string(),
      media: z.enum(["video"]).optional().openapi({ description: "省くと音声" }),
    }),
  },
  responses: { 101: { description: "WebSocket upgrade" } },
});
