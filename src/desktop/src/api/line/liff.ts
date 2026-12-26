/**
 * api/line/liff.ts — api.line の LIFF（あみだくじ・スケジュール・アンケート）。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import type { InferRequestType } from "hono/client";
import { encodeParams, rpc, rpcJson } from "../http.js";
import type { liffRouter } from "../../../../backend/api/line/liff.js";

const line = rpc<typeof liffRouter>("/line")[":accountId"];
const { ladder, schedule, poll } = line;
const event = schedule.events[":eventId"];
const question = poll[":questionId"];

type Json<T> = InferRequestType<T> extends { json: infer J } ? J : never;

export const lineLiff = {
  warm: (accountId: string, app: "ladder" | "schedule" | "poll", chatMid: string) =>
    rpcJson(line.liff.warm.$post({ param: encodeParams({ accountId }), json: { app, chatMid } })),
};

export const lineLadder = {
  members: (accountId: string, chatMid: string) =>
    rpcJson(ladder.members[":chatMid"].$get({ param: encodeParams({ accountId, chatMid }) })),
  generate: (accountId: string, chatMid: string, memberIds: string[], options: string[]) =>
    rpcJson(
      ladder.generate.$post({
        param: encodeParams({ accountId }),
        json: { chatMid, memberIds, options },
      }),
    ),
  result: (accountId: string, chatMid: string, hash: string) =>
    rpcJson(
      ladder.result[":chatMid"][":hash"].$get({
        param: encodeParams({ accountId, chatMid, hash }),
      }),
    ),
  message: (accountId: string, chatMid: string, hash: string) =>
    rpcJson(ladder.message.$post({ param: encodeParams({ accountId }), json: { chatMid, hash } })),
};

export const lineSchedule = {
  create: (
    accountId: string,
    chatMid: string,
    data: Omit<Json<typeof schedule.events.$post>, "chatMid">,
  ) =>
    rpcJson(
      schedule.events.$post({ param: encodeParams({ accountId }), json: { chatMid, ...data } }),
    ),
  answer: (
    accountId: string,
    chatMid: string,
    eventId: string,
    answers: { candidate: number; status: string }[],
    comment?: string,
  ) =>
    rpcJson(
      event.answer.$post({
        param: encodeParams({ accountId, eventId }),
        json: { chatMid, answers, comment },
      }),
    ),
  share: (
    accountId: string,
    chatMid: string,
    eventId: string,
    groupEncIds: string[],
    comment?: string,
  ) =>
    rpcJson(
      event.share.$post({
        param: encodeParams({ accountId, eventId }),
        json: { chatMid, groupEncIds, comment },
      }),
    ),
  event: (accountId: string, chatMid: string, eventId: string) =>
    rpcJson(event[":chatMid"].$get({ param: encodeParams({ accountId, eventId, chatMid }) })),
  groups: (accountId: string, chatMid: string) =>
    rpcJson(schedule.groups[":chatMid"].$get({ param: encodeParams({ accountId, chatMid }) })),
  group: (accountId: string, chatMid: string) =>
    rpcJson(schedule.group[":chatMid"].$get({ param: encodeParams({ accountId, chatMid }) })),
};

export const linePoll = {
  create: (
    accountId: string,
    chatMid: string,
    data: Omit<Json<typeof poll.create.$post>, "chatMid">,
  ) =>
    rpcJson(poll.create.$post({ param: encodeParams({ accountId }), json: { chatMid, ...data } })),
  vote: (accountId: string, chatMid: string, questionId: string, choiceIds: string[]) =>
    rpcJson(
      question.vote.$post({
        param: encodeParams({ accountId, questionId }),
        json: { chatMid, choiceIds },
      }),
    ),
  question: (accountId: string, chatMid: string, questionId: string) =>
    rpcJson(question[":chatMid"].$get({ param: encodeParams({ accountId, questionId, chatMid }) })),
  close: (accountId: string, chatMid: string, questionId: string) =>
    rpcJson(
      question.close[":chatMid"].$post({ param: encodeParams({ accountId, questionId, chatMid }) }),
    ),
  announce: (accountId: string, chatMid: string, questionId: string) =>
    rpcJson(
      question.announce.$post({
        param: encodeParams({ accountId, questionId }),
        json: { chatMid },
      }),
    ),
};
