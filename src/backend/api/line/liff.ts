/**
 * api/line/liff.ts — BFF (/api/line) ルート: LIFF: あみだくじ・スケジュール・アンケート
 *
 * api/line.ts が lineRouter にまとめる。
 */

import { Hono } from "hono";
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
import { jsonBody } from "../jsonBody.js";
import { handleError, isLiffError } from "./shared.js";
import { childLogger } from "../../logger.js";

const log = childLogger("bff:line");

// 画面から送る値の型
type Warm = { app: "ladder" | "schedule" | "poll"; chatMid: string };
type LadderGenerate = { chatMid: string; memberIds: string[]; options: string[] };
type LadderMessage = { chatMid: string; hash: string };
type ScheduleEvent = {
  chatMid: string;
  name: string;
  description?: string;
  candidates: number[];
  pictureId?: number;
};
type ScheduleAnswer = {
  chatMid: string;
  answers: { candidate: number; status: string }[];
  comment?: string;
};
type ScheduleShare = { chatMid: string; groupEncIds: string[]; comment?: string };
type PollCreate = {
  chatMid: string;
  title: string;
  multiple?: boolean;
  anonymous?: boolean;
  closeDate?: number;
  choiceList: { text: string }[];
};
type PollVote = { chatMid: string; choiceIds: string[] };
type InChat = { chatMid: string };

export const liffRouter = new Hono()
  // ─── LIFF 機能: あみだくじ ─────────────────────────────────
  .post("/:accountId/liff/warm", jsonBody<Warm>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<Warm>();
    try {
      await liffWarm(accountId, body.app, body.chatMid);
      return c.json({ ok: true });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/ladder/members/:chatMid", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    try {
      const ladderRes = await ladderMembers(accountId, chatMid);
      const liffErr = isLiffError(ladderRes);
      if (liffErr) return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      return c.json({ ok: true, data: ladderRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/ladder/generate", jsonBody<LadderGenerate>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<LadderGenerate>();
    try {
      const ladderRes = await ladderGenerate(accountId, body.chatMid, body.memberIds, body.options);
      const liffErr = isLiffError(ladderRes);
      if (liffErr) return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      return c.json({ ok: true, data: ladderRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/ladder/result/:chatMid/:hash", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    const hash = c.req.param("hash");
    try {
      const ladderRes = await ladderResult(accountId, chatMid, hash);
      const liffErr = isLiffError(ladderRes);
      if (liffErr) return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      return c.json({ ok: true, data: ladderRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/ladder/message", jsonBody<LadderMessage>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<LadderMessage>();
    try {
      const ladderRes = await ladderMessage(accountId, body.chatMid, body.hash);
      const liffErr = isLiffError(ladderRes);
      if (liffErr) return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      return c.json({ ok: true, data: ladderRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── LIFF 機能: スケジュール ────────────────────────────────
  .post("/:accountId/schedule/events", jsonBody<ScheduleEvent>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<ScheduleEvent>();
    try {
      const schedRes = await scheduleCreate(accountId, body.chatMid, body);
      const liffErr = isLiffError(schedRes);
      if (liffErr) return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      return c.json({ ok: true, data: schedRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/schedule/events/:eventId/answer", jsonBody<ScheduleAnswer>(), async (c) => {
    const accountId = c.req.param("accountId");
    const eventId = c.req.param("eventId");
    const body = await c.req.json<ScheduleAnswer>();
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
        return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      }
      return c.json({ ok: true, data: ansRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/schedule/events/:eventId/share", jsonBody<ScheduleShare>(), async (c) => {
    const accountId = c.req.param("accountId");
    const eventId = c.req.param("eventId");
    const body = await c.req.json<ScheduleShare>();
    try {
      const schedRes = await scheduleShare(
        accountId,
        body.chatMid,
        eventId,
        body.groupEncIds,
        body.comment,
      );
      const liffErr = isLiffError(schedRes);
      if (liffErr) return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      return c.json({ ok: true, data: schedRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/schedule/events/:eventId/:chatMid", async (c) => {
    const accountId = c.req.param("accountId");
    const eventId = c.req.param("eventId");
    const chatMid = c.req.param("chatMid");
    try {
      const schedRes = await scheduleEvent(accountId, chatMid, eventId);
      const liffErr = isLiffError(schedRes);
      if (liffErr) return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      return c.json({ ok: true, data: schedRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/schedule/groups/:chatMid", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    try {
      const schedRes = await scheduleGroups(accountId, chatMid);
      const liffErr = isLiffError(schedRes);
      if (liffErr) return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      return c.json({ ok: true, data: schedRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // 特定グループの encId を直接取得（共有先決定のための名前マッチングを不要にする）
  .get("/:accountId/schedule/group/:chatMid", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    try {
      const schedRes = await scheduleGroup(accountId, chatMid);
      const liffErr = isLiffError(schedRes);
      if (liffErr) return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      return c.json({ ok: true, data: schedRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/schedule/friends/:chatMid", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    try {
      const schedRes = await scheduleFriends(accountId, chatMid);
      const liffErr = isLiffError(schedRes);
      if (liffErr) return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      return c.json({ ok: true, data: schedRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── LIFF 機能: アンケート ─────────────────────────────────
  .post("/:accountId/poll/create", jsonBody<PollCreate>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<PollCreate>();
    try {
      const pollRes = await pollCreate(accountId, body.chatMid, body);
      const liffErr = isLiffError(pollRes);
      if (liffErr) {
        log.error({ accountId, chatMid: body.chatMid, liffErr, pollRes }, "poll create liff error");
        return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      }
      return c.json({ ok: true, data: pollRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/poll/:questionId/vote", jsonBody<PollVote>(), async (c) => {
    const accountId = c.req.param("accountId");
    const questionId = c.req.param("questionId");
    const body = await c.req.json<PollVote>();
    try {
      const pollRes = await pollVote(accountId, body.chatMid, questionId, body.choiceIds);
      const liffErr = isLiffError(pollRes);
      if (liffErr) {
        return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      }
      return c.json({ ok: true, data: pollRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // 次の :questionId/:chatMid より先に登録する。後だと list が questionId になる。
  .get("/:accountId/poll/list/:chatMid", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    try {
      const pollRes = await pollList(accountId, chatMid);
      const liffErr = isLiffError(pollRes);
      if (liffErr) {
        return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      }
      return c.json({ ok: true, data: pollRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/poll/:questionId/:chatMid", async (c) => {
    const accountId = c.req.param("accountId");
    const questionId = c.req.param("questionId");
    const chatMid = c.req.param("chatMid");
    try {
      const pollRes = await pollQuestion(accountId, chatMid, questionId);
      const liffErr = isLiffError(pollRes);
      if (liffErr) {
        return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      }
      return c.json({ ok: true, data: pollRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/poll/:questionId/close/:chatMid", async (c) => {
    const accountId = c.req.param("accountId");
    const questionId = c.req.param("questionId");
    const chatMid = c.req.param("chatMid");
    try {
      const pollRes = await pollClose(accountId, chatMid, questionId);
      const liffErr = isLiffError(pollRes);
      if (liffErr) {
        return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      }
      return c.json({ ok: true, data: pollRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/poll/:questionId/remove/:chatMid", async (c) => {
    const accountId = c.req.param("accountId");
    const questionId = c.req.param("questionId");
    const chatMid = c.req.param("chatMid");
    try {
      const pollRes = await pollRemove(accountId, chatMid, questionId);
      const liffErr = isLiffError(pollRes);
      if (liffErr) {
        return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      }
      return c.json({ ok: true, data: pollRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/poll/:questionId/announce", jsonBody<InChat>(), async (c) => {
    const accountId = c.req.param("accountId");
    const questionId = c.req.param("questionId");
    const body = await c.req.json<InChat>();
    try {
      const pollRes = await pollAnnounce(accountId, body.chatMid, questionId);
      const liffErr = isLiffError(pollRes);
      if (liffErr) {
        return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      }
      return c.json({ ok: true, data: pollRes });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/poll/:questionId/remind", jsonBody<InChat>(), async (c) => {
    const accountId = c.req.param("accountId");
    const questionId = c.req.param("questionId");
    const body = await c.req.json<InChat>();
    try {
      const pollRes = await pollRemind(accountId, body.chatMid, questionId);
      const liffErr = isLiffError(pollRes);
      if (liffErr) {
        return c.json({ ok: false, error: liffErr.statusMessage }, 502);
      }
      return c.json({ ok: true, data: pollRes });
    } catch (err) {
      return handleError(err, c);
    }
  });
