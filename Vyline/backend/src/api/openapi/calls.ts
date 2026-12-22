/** openapi/calls.ts — calls ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, chatMid, ok, error, jsonRes, okRes, body } from "./helpers.js";

export const callsRoutes: Array<[string, Method, OpSpec]> = [
  // ── calls ───────────────────────────────────────────────
  [
    "/api/line/{accountId}/call/start",
    "post",
    {
      op: "startCall",
      summary: "通話開始",
      description: "1:1通話セッション開始。映像は callType=VIDEO と media=video WebSocket を使用",
      tags: ["calls"],
      params: [acc],
      requestBody: body(["to"], {
        to: { type: "string" },
        callType: { type: "string", enum: ["AUDIO", "VIDEO"], default: "AUDIO" },
      }),
      responses: { "200": jsonRes("通話セッション。VIDEO時は video.available=true") },
    },
  ],
  [
    "/api/line/{accountId}/call",
    "post",
    {
      op: "acquireCallRouteLegacy",
      summary: "通話ルート確保（互換 API）",
      description: "direct は to、group は kind=group と chatMid を指定する",
      tags: ["calls"],
      params: [acc],
      requestBody: body([], {
        to: { type: "string" },
        chatMid: { type: "string" },
        callType: { type: "string", enum: ["AUDIO", "VIDEO"], default: "AUDIO" },
        kind: { type: "string", enum: ["direct", "group"] },
      }),
      responses: {
        "200": jsonRes("{ ok, route }"),
        "400": {
          description: "to または chatMid が不足",
          content: { "application/json": { schema: error } },
        },
      },
    },
  ],
  [
    "/api/line/{accountId}/call/end",
    "post",
    {
      op: "endCall",
      summary: "通話終了",
      tags: ["calls"],
      params: [acc],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/call/status",
    "get",
    {
      op: "getCallStatus",
      summary: "通話ステータス取得",
      description: "Vyline 拡張",
      tags: ["calls"],
      params: [acc],
      responses: { "200": jsonRes("ステータス") },
    },
  ],
  [
    "/api/line/{accountId}/call/active",
    "get",
    {
      op: "getActiveCall",
      summary: "アクティブ通話取得",
      description: "Vyline 拡張",
      tags: ["calls"],
      params: [acc],
      responses: { "200": jsonRes("通話") },
    },
  ],
  [
    "/api/line/{accountId}/call/group-status",
    "get",
    {
      op: "getGroupCallStatus",
      summary: "グループ通話ステータス取得",
      tags: ["calls"],
      params: [acc],
      responses: { "200": jsonRes("ステータス") },
    },
  ],
  [
    "/line/{accountId}/call/ws",
    "get",
    {
      op: "connectCallWebSocket",
      summary: "通話 PCM ブリッジ WebSocket",
      description: "Vyline 拡張。Swagger UI からは接続不可（WebSocket 専用）",
      tags: ["calls"],
      params: [acc],
      responses: { "101": { description: "WebSocket upgrade" } },
    },
  ],
];
