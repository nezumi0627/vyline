/** openapi/polls.ts — polls ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, chatMid, pathParam, jsonRes, okRes, body } from "./helpers.js";

export const pollsRoutes: Array<[string, Method, OpSpec]> = [
  // ── polls ───────────────────────────────────────────────
  [
    "/api/line/{accountId}/poll/create",
    "post",
    {
      op: "createPoll",
      summary: "アンケート作成",
      tags: ["polls"],
      params: [acc],
      requestBody: body(["chatMid", "title", "options"], {
        chatMid: { type: "string" },
        title: { type: "string" },
        options: { type: "array", items: { type: "string" } },
        multiple: { type: "boolean" },
        anonymous: { type: "boolean" },
      }),
      responses: { "200": jsonRes("作成結果") },
    },
  ],
  [
    "/api/line/{accountId}/poll/{questionId}/vote",
    "post",
    {
      op: "votePoll",
      summary: "アンケート投票",
      description: "LINE: votePoll",
      tags: ["polls"],
      params: [acc, pathParam("questionId", "質問 ID")],
      requestBody: body(["optionIndexes"], {
        optionIndexes: { type: "array", items: { type: "integer" } },
      }),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/poll/{questionId}/{chatMid}",
    "get",
    {
      op: "getPoll",
      summary: "アンケート取得",
      description: "LINE: getPollDetail",
      tags: ["polls"],
      params: [acc, pathParam("questionId", "質問 ID"), chatMid],
      responses: { "200": jsonRes("アンケート") },
    },
  ],
  [
    "/api/line/{accountId}/poll/list/{chatMid}",
    "get",
    {
      op: "getPollList",
      summary: "アンケート一覧取得",
      tags: ["polls"],
      params: [acc, chatMid],
      responses: { "200": jsonRes("アンケート配列") },
    },
  ],
  [
    "/api/line/{accountId}/poll/{questionId}/close/{chatMid}",
    "post",
    {
      op: "closePoll",
      summary: "アンケート締め切り",
      tags: ["polls"],
      params: [acc, pathParam("questionId", "質問 ID"), chatMid],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/poll/{questionId}/remove/{chatMid}",
    "post",
    {
      op: "removePoll",
      summary: "アンケート削除",
      tags: ["polls"],
      params: [acc, pathParam("questionId", "質問 ID"), chatMid],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/poll/{questionId}/announce",
    "post",
    {
      op: "announcePoll",
      summary: "アンケート告知",
      tags: ["polls"],
      params: [acc, pathParam("questionId", "質問 ID")],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/poll/{questionId}/remind",
    "post",
    {
      op: "remindPoll",
      summary: "アンケートリマインド",
      tags: ["polls"],
      params: [acc, pathParam("questionId", "質問 ID")],
      responses: { "200": okRes() },
    },
  ],
];
