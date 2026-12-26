/**
 * api/line/liff.ts — BFF (/api/line) ルート: LIFF: あみだくじ・スケジュール・アンケート
 *
 * api/line.ts が lineRouter にまとめる。
 */

import {
  ladderMembers,
  ladderGenerate,
  ladderResult,
  ladderMessage,
  scheduleCreate,
  scheduleAnswer,
  scheduleShare,
  scheduleEvent,
  scheduleGroups,
  scheduleGroup,
  scheduleFriends,
  pollList,
  pollCreate,
  pollVote,
  pollQuestion,
  pollClose,
  pollRemove,
  pollAnnounce,
  liffWarm,
  pollRemind,
} from "../../service/liffFeatures.js";
import { handleError, isLiffError } from "./shared.js";
import { childLogger } from "../../logger.js";
import {
  Account,
  AccountChat,
  createRoute,
  createRouter,
  errors,
  fail,
  failure,
  jsonBody,
  object,
  ok,
  optional,
  param,
  params,
  required,
  success,
  z,
} from "../openapi.js";

const log = childLogger("bff:line");

/** 画面が LINE の応答から受けて、そのまま送り返す ID。数値で来ても断らない。 */
const LineIds = z.array(z.union([z.string(), z.number()])) as unknown as z.ZodArray<z.ZodString>;

export const liffRouter = createRouter()
  // ─── LIFF 機能: あみだくじ ─────────────────────────────────
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/liff/warm",
      operationId: "warmLiff",
      summary: "LIFF ウォームアップ",
      tags: ["misc"],
      request: {
        params: Account,
        body: jsonBody({ app: z.enum(["ladder", "schedule", "poll"]), chatMid: required() }),
      },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        await liffWarm(accountId, body.app, body.chatMid);
        return success(c);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/ladder/members/{chatMid}",
      operationId: "getLadderMembers",
      summary: "階段（人数確認）メンバー取得",
      tags: ["misc"],
      request: { params: AccountChat },
      responses: { 200: ok("メンバー配列", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      try {
        const ladderRes = await ladderMembers(accountId, chatMid);
        const liffErr = isLiffError(ladderRes);
        if (liffErr) return fail(c, 502, liffErr.statusMessage);
        return success(c, { data: ladderRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/ladder/generate",
      operationId: "generateLadder",
      summary: "階段生成",
      tags: ["misc"],
      request: {
        params: Account,
        body: jsonBody({
          chatMid: required(),
          memberIds: z.array(z.string()),
          options: z.array(z.string()),
        }),
      },
      responses: { 200: ok("ハッシュ", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const ladderRes = await ladderGenerate(
          accountId,
          body.chatMid,
          body.memberIds,
          body.options,
        );
        const liffErr = isLiffError(ladderRes);
        if (liffErr) return fail(c, 502, liffErr.statusMessage);
        return success(c, { data: ladderRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/ladder/result/{chatMid}/{hash}",
      operationId: "getLadderResult",
      summary: "階段結果取得",
      tags: ["misc"],
      request: { params: Account.extend({ chatMid: params.chatMid, hash: param("生成ハッシュ") }) },
      responses: { 200: ok("結果画像", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      const hash = c.req.param("hash");
      try {
        const ladderRes = await ladderResult(accountId, chatMid, hash);
        const liffErr = isLiffError(ladderRes);
        if (liffErr) return fail(c, 502, liffErr.statusMessage);
        return success(c, { data: ladderRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/ladder/message",
      operationId: "sendLadderMessage",
      summary: "階段メッセージ送信",
      tags: ["misc"],
      request: { params: Account, body: jsonBody({ chatMid: required(), hash: z.string() }) },
      responses: { 200: ok("結果", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const ladderRes = await ladderMessage(accountId, body.chatMid, body.hash);
        const liffErr = isLiffError(ladderRes);
        if (liffErr) return fail(c, 502, liffErr.statusMessage);
        return success(c, { data: ladderRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── LIFF 機能: スケジュール ────────────────────────────────
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/schedule/events",
      operationId: "createScheduleEvent",
      summary: "予定作成",
      tags: ["schedule"],
      request: {
        params: Account,
        body: jsonBody({
          chatMid: required(),
          name: z.string(),
          description: optional(z.string()),
          candidates: z.array(z.number()),
          pictureId: optional(z.number()),
        }),
      },
      responses: { 200: ok("作成結果", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const schedRes = await scheduleCreate(accountId, body.chatMid, body);
        const liffErr = isLiffError(schedRes);
        if (liffErr) return fail(c, 502, liffErr.statusMessage);
        return success(c, { data: schedRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/schedule/events/{eventId}/answer",
      operationId: "answerScheduleEvent",
      summary: "予定出欠回答",
      tags: ["schedule"],
      request: {
        params: Account.extend({ eventId: param("予定 ID") }),
        body: jsonBody({
          chatMid: required(),
          answers: z.array(object({ candidate: z.number(), status: z.string() })),
          comment: optional(z.string()),
        }),
      },
      responses: { 200: ok("結果", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const eventId = c.req.param("eventId");
      const body = c.req.valid("json");
      try {
        const ansRes = await scheduleAnswer(
          accountId,
          body.chatMid,
          eventId,
          body.answers,
          body.comment,
        );
        const liffErr = isLiffError(ansRes);
        if (liffErr) {
          return fail(c, 502, liffErr.statusMessage);
        }
        return success(c, { data: ansRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/schedule/events/{eventId}/share",
      operationId: "shareScheduleEvent",
      summary: "予定共有",
      tags: ["schedule"],
      request: {
        params: Account.extend({ eventId: param("予定 ID") }),
        body: jsonBody({
          chatMid: required(),
          groupEncIds: LineIds,
          comment: optional(z.string()),
        }),
      },
      responses: { 200: ok("結果", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const eventId = c.req.param("eventId");
      const body = c.req.valid("json");
      try {
        const schedRes = await scheduleShare(
          accountId,
          body.chatMid,
          eventId,
          body.groupEncIds,
          body.comment,
        );
        const liffErr = isLiffError(schedRes);
        if (liffErr) return fail(c, 502, liffErr.statusMessage);
        return success(c, { data: schedRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/schedule/events/{eventId}/{chatMid}",
      operationId: "getScheduleEvent",
      summary: "予定取得",
      tags: ["schedule"],
      request: { params: Account.extend({ eventId: param("予定 ID"), chatMid: params.chatMid }) },
      responses: { 200: ok("予定", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const eventId = c.req.param("eventId");
      const chatMid = c.req.param("chatMid");
      try {
        const schedRes = await scheduleEvent(accountId, chatMid, eventId);
        const liffErr = isLiffError(schedRes);
        if (liffErr) return fail(c, 502, liffErr.statusMessage);
        return success(c, { data: schedRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/schedule/groups/{chatMid}",
      operationId: "getGroupScheduleEvents",
      summary: "グループ予定一覧",
      tags: ["schedule"],
      request: { params: AccountChat },
      responses: { 200: ok("予定配列", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      try {
        const schedRes = await scheduleGroups(accountId, chatMid);
        const liffErr = isLiffError(schedRes);
        if (liffErr) return fail(c, 502, liffErr.statusMessage);
        return success(c, { data: schedRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // 特定グループの encId を直接取得（共有先決定のための名前マッチングを不要にする）
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/schedule/group/{chatMid}",
      operationId: "getScheduleGroup",
      summary: "特定グループの予定共有情報を取得",
      description: "Vyline LIFF 拡張。共有先決定用の encId を直接取得する",
      tags: ["schedule"],
      request: { params: AccountChat },
      responses: {
        200: ok("グループ予定共有情報", { data: z.unknown() }),
        502: failure("LIFF 側エラー"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      try {
        const schedRes = await scheduleGroup(accountId, chatMid);
        const liffErr = isLiffError(schedRes);
        if (liffErr) return fail(c, 502, liffErr.statusMessage);
        return success(c, { data: schedRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/schedule/friends/{chatMid}",
      operationId: "getFriendScheduleEvents",
      summary: "友だち予定一覧",
      tags: ["schedule"],
      request: { params: AccountChat },
      responses: { 200: ok("予定配列", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      try {
        const schedRes = await scheduleFriends(accountId, chatMid);
        const liffErr = isLiffError(schedRes);
        if (liffErr) return fail(c, 502, liffErr.statusMessage);
        return success(c, { data: schedRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── LIFF 機能: アンケート ─────────────────────────────────
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/poll/create",
      operationId: "createPoll",
      summary: "アンケート作成",
      tags: ["polls"],
      request: {
        params: Account,
        body: jsonBody({
          chatMid: required(),
          title: z.string(),
          multiple: optional(z.boolean()),
          anonymous: optional(z.boolean()),
          closeDate: optional(z.number()),
          choiceList: z.array(object({ text: z.string() })),
        }),
      },
      responses: { 200: ok("作成結果", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const pollRes = await pollCreate(accountId, body.chatMid, body);
        const liffErr = isLiffError(pollRes);
        if (liffErr) {
          log.error(
            { accountId, chatMid: body.chatMid, liffErr, pollRes },
            "poll create liff error",
          );
          return fail(c, 502, liffErr.statusMessage);
        }
        return success(c, { data: pollRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/poll/{questionId}/vote",
      operationId: "votePoll",
      summary: "アンケート投票",
      description: "LINE: votePoll",
      tags: ["polls"],
      request: {
        params: Account.extend({ questionId: param("質問 ID") }),
        body: jsonBody({ chatMid: required(), choiceIds: LineIds }),
      },
      responses: { 200: ok("結果", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const questionId = c.req.param("questionId");
      const body = c.req.valid("json");
      try {
        const pollRes = await pollVote(accountId, body.chatMid, questionId, body.choiceIds);
        const liffErr = isLiffError(pollRes);
        if (liffErr) {
          return fail(c, 502, liffErr.statusMessage);
        }
        return success(c, { data: pollRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // 次の :questionId/:chatMid より先に登録する。後だと list が questionId になる。
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/poll/list/{chatMid}",
      operationId: "getPollList",
      summary: "アンケート一覧取得",
      tags: ["polls"],
      request: { params: AccountChat },
      responses: { 200: ok("アンケート配列", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      try {
        const pollRes = await pollList(accountId, chatMid);
        const liffErr = isLiffError(pollRes);
        if (liffErr) {
          return fail(c, 502, liffErr.statusMessage);
        }
        return success(c, { data: pollRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/poll/{questionId}/{chatMid}",
      operationId: "getPoll",
      summary: "アンケート取得",
      description: "LINE: getPollDetail",
      tags: ["polls"],
      request: {
        params: Account.extend({ questionId: param("質問 ID"), chatMid: params.chatMid }),
      },
      responses: { 200: ok("アンケート", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const questionId = c.req.param("questionId");
      const chatMid = c.req.param("chatMid");
      try {
        const pollRes = await pollQuestion(accountId, chatMid, questionId);
        const liffErr = isLiffError(pollRes);
        if (liffErr) {
          return fail(c, 502, liffErr.statusMessage);
        }
        return success(c, { data: pollRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/poll/{questionId}/close/{chatMid}",
      operationId: "closePoll",
      summary: "アンケート締め切り",
      tags: ["polls"],
      request: {
        params: Account.extend({ questionId: param("質問 ID"), chatMid: params.chatMid }),
      },
      responses: { 200: ok("結果", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const questionId = c.req.param("questionId");
      const chatMid = c.req.param("chatMid");
      try {
        const pollRes = await pollClose(accountId, chatMid, questionId);
        const liffErr = isLiffError(pollRes);
        if (liffErr) {
          return fail(c, 502, liffErr.statusMessage);
        }
        return success(c, { data: pollRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/poll/{questionId}/remove/{chatMid}",
      operationId: "removePoll",
      summary: "アンケート削除",
      tags: ["polls"],
      request: {
        params: Account.extend({ questionId: param("質問 ID"), chatMid: params.chatMid }),
      },
      responses: { 200: ok("結果", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const questionId = c.req.param("questionId");
      const chatMid = c.req.param("chatMid");
      try {
        const pollRes = await pollRemove(accountId, chatMid, questionId);
        const liffErr = isLiffError(pollRes);
        if (liffErr) {
          return fail(c, 502, liffErr.statusMessage);
        }
        return success(c, { data: pollRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/poll/{questionId}/announce",
      operationId: "announcePoll",
      summary: "アンケート告知",
      tags: ["polls"],
      request: {
        params: Account.extend({ questionId: param("質問 ID") }),
        body: jsonBody({ chatMid: required() }),
      },
      responses: { 200: ok("結果", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const questionId = c.req.param("questionId");
      const body = c.req.valid("json");
      try {
        const pollRes = await pollAnnounce(accountId, body.chatMid, questionId);
        const liffErr = isLiffError(pollRes);
        if (liffErr) {
          return fail(c, 502, liffErr.statusMessage);
        }
        return success(c, { data: pollRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/poll/{questionId}/remind",
      operationId: "remindPoll",
      summary: "アンケートリマインド",
      tags: ["polls"],
      request: {
        params: Account.extend({ questionId: param("質問 ID") }),
        body: jsonBody({ chatMid: required() }),
      },
      responses: { 200: ok("結果", { data: z.unknown() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const questionId = c.req.param("questionId");
      const body = c.req.valid("json");
      try {
        const pollRes = await pollRemind(accountId, body.chatMid, questionId);
        const liffErr = isLiffError(pollRes);
        if (liffErr) {
          return fail(c, 502, liffErr.statusMessage);
        }
        return success(c, { data: pollRes });
      } catch (err) {
        return handleError(err, c);
      }
    },
  );
