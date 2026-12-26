/**
 * api/line/liff.ts — api.line の LIFF（あみだくじ・スケジュール・アンケート）。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import { request } from "../http.js";

export const lineLiff = {
  warm: (accountId: string, app: "ladder" | "schedule" | "poll", chatMid: string) =>
    request<{ ok: boolean }>("POST", `/line/${accountId}/liff/warm`, { app, chatMid }),
};

export const lineLadder = {
  members: (accountId: string, chatMid: string) =>
    request<{ ok: boolean; data: unknown }>(
      "GET",
      `/line/${accountId}/ladder/members/${encodeURIComponent(chatMid)}`,
    ),
  generate: (accountId: string, chatMid: string, memberIds: string[], options: string[]) =>
    request<{ ok: boolean; data: unknown }>("POST", `/line/${accountId}/ladder/generate`, {
      chatMid,
      memberIds,
      options,
    }),
  result: (accountId: string, chatMid: string, hash: string) =>
    request<{ ok: boolean; data: unknown }>(
      "GET",
      `/line/${accountId}/ladder/result/${encodeURIComponent(chatMid)}/${hash}`,
    ),
  message: (accountId: string, chatMid: string, hash: string) =>
    request<{ ok: boolean; data: unknown }>("POST", `/line/${accountId}/ladder/message`, {
      chatMid,
      hash,
    }),
};

export const lineSchedule = {
  create: (
    accountId: string,
    chatMid: string,
    data: { name: string; description?: string; candidates: number[]; pictureId?: number },
  ) =>
    request<{ ok: boolean; data: unknown }>("POST", `/line/${accountId}/schedule/events`, {
      chatMid,
      ...data,
    }),
  answer: (
    accountId: string,
    chatMid: string,
    eventId: string,
    answers: { candidate: number; status: string }[],
    comment?: string,
  ) =>
    request<{ ok: boolean; data: unknown }>(
      "POST",
      `/line/${accountId}/schedule/events/${eventId}/answer`,
      { chatMid, answers, comment },
    ),
  share: (
    accountId: string,
    chatMid: string,
    eventId: string,
    groupEncIds: string[],
    comment?: string,
  ) =>
    request<{ ok: boolean; data: unknown }>(
      "POST",
      `/line/${accountId}/schedule/events/${eventId}/share`,
      { chatMid, groupEncIds, comment },
    ),
  event: (accountId: string, chatMid: string, eventId: string) =>
    request<{ ok: boolean; data: unknown }>(
      "GET",
      `/line/${accountId}/schedule/events/${eventId}/${encodeURIComponent(chatMid)}`,
    ),
  groups: (accountId: string, chatMid: string) =>
    request<{ ok: boolean; data: unknown }>(
      "GET",
      `/line/${accountId}/schedule/groups/${encodeURIComponent(chatMid)}`,
    ),
  group: (accountId: string, chatMid: string) =>
    request<{ ok: boolean; data: unknown }>(
      "GET",
      `/line/${accountId}/schedule/group/${encodeURIComponent(chatMid)}`,
    ),
};

export const linePoll = {
  create: (
    accountId: string,
    chatMid: string,
    data: {
      title: string;
      multiple?: boolean;
      anonymous?: boolean;
      closeDate?: number;
      choiceList: { text: string }[];
    },
  ) =>
    request<{ ok: boolean; data: unknown }>("POST", `/line/${accountId}/poll/create`, {
      chatMid,
      ...data,
    }),
  vote: (accountId: string, chatMid: string, questionId: string, choiceIds: string[]) =>
    request<{ ok: boolean; data: unknown }>("POST", `/line/${accountId}/poll/${questionId}/vote`, {
      chatMid,
      choiceIds,
    }),
  question: (accountId: string, chatMid: string, questionId: string) =>
    request<{ ok: boolean; data: unknown }>(
      "GET",
      `/line/${accountId}/poll/${questionId}/${encodeURIComponent(chatMid)}`,
    ),
  close: (accountId: string, chatMid: string, questionId: string) =>
    request<{ ok: boolean; data: unknown }>(
      "POST",
      `/line/${accountId}/poll/${questionId}/close/${encodeURIComponent(chatMid)}`,
    ),
  announce: (accountId: string, chatMid: string, questionId: string) =>
    request<{ ok: boolean; data: unknown }>(
      "POST",
      `/line/${accountId}/poll/${questionId}/announce`,
      {
        chatMid,
      },
    ),
};
