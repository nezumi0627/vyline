/** openapi/schedule.ts — schedule ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, chatMid, pathParam, error, jsonRes, okRes, body } from "./helpers.js";

export const scheduleRoutes: Array<[string, Method, OpSpec]> = [
  // ── schedule ────────────────────────────────────────────
  [
    "/api/line/{accountId}/schedule/events",
    "post",
    {
      op: "createScheduleEvent",
      summary: "予定作成",
      tags: ["schedule"],
      params: [acc],
      requestBody: body(["chatMid"], { chatMid: { type: "string" } }),
      responses: { "200": jsonRes("作成結果") },
    },
  ],
  [
    "/api/line/{accountId}/schedule/events/{eventId}/answer",
    "post",
    {
      op: "answerScheduleEvent",
      summary: "予定出欠回答",
      tags: ["schedule"],
      params: [acc, pathParam("eventId", "予定 ID")],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/schedule/events/{eventId}/share",
    "post",
    {
      op: "shareScheduleEvent",
      summary: "予定共有",
      tags: ["schedule"],
      params: [acc, pathParam("eventId", "予定 ID")],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/schedule/events/{eventId}/{chatMid}",
    "get",
    {
      op: "getScheduleEvent",
      summary: "予定取得",
      tags: ["schedule"],
      params: [acc, pathParam("eventId", "予定 ID"), chatMid],
      responses: { "200": jsonRes("予定") },
    },
  ],
  [
    "/api/line/{accountId}/schedule/groups/{chatMid}",
    "get",
    {
      op: "getGroupScheduleEvents",
      summary: "グループ予定一覧",
      tags: ["schedule"],
      params: [acc, chatMid],
      responses: { "200": jsonRes("予定配列") },
    },
  ],
  [
    "/api/line/{accountId}/schedule/group/{chatMid}",
    "get",
    {
      op: "getScheduleGroup",
      summary: "特定グループの予定共有情報を取得",
      description: "Vyline LIFF 拡張。共有先決定用の encId を直接取得する",
      tags: ["schedule"],
      params: [acc, chatMid],
      responses: {
        "200": jsonRes("グループ予定共有情報"),
        "502": { description: "LIFF 側エラー", content: { "application/json": { schema: error } } },
      },
    },
  ],
  [
    "/api/line/{accountId}/schedule/friends/{chatMid}",
    "get",
    {
      op: "getFriendScheduleEvents",
      summary: "友だち予定一覧",
      tags: ["schedule"],
      params: [acc, chatMid],
      responses: { "200": jsonRes("予定配列") },
    },
  ],
];
