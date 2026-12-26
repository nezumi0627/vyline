/**
 * api/line/read.ts — BFF (/api/line) ルート: 既読・既読範囲（重複抑止つき）
 *
 * api/line.ts が lineRouter にまとめる。
 */

import {
  markAsRead,
  markAllAsRead,
  markAsReadBatch,
  getReadReceiptsForChat,
  fetchChatMemberMids,
} from "../../service/lineService.js";
import { handleError } from "./shared.js";
import { childLogger } from "../../logger.js";
import {
  Account,
  AccountChat,
  createRoute,
  createRouter,
  errors,
  fail,
  failure,
  flag,
  jsonBody,
  object,
  ok,
  okWith,
  optional,
  optionalBody,
  required,
  success,
  z,
} from "../openapi.js";

const log = childLogger("bff:line");

// ─── GET /line/:accountId/read-receipts/:chatMid ───
// 自分の送信メッセージの既読状態を軽量取得（ポーリング用）

type ReadReceiptPayload = {
  receipts: Awaited<ReturnType<typeof getReadReceiptsForChat>>["receipts"];
  peerReadUpTo?: string;
  memberReadWatermarks?: Array<{ mid: string; upTo: string }>;
  readSnapshotV4?: Awaited<ReturnType<typeof getReadReceiptsForChat>>["readSnapshotV4"];
  memberMids?: string[];
};

const readReceiptInflight = new Map<string, Promise<ReadReceiptPayload>>();

export const readRouter = createRouter()
  // ─── POST /line/:accountId/read ───────────────
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/sendChatChecked",
      operationId: "sendChatChecked",
      summary: "既読送信",
      description: "LINE: TalkService.sendChatChecked",
      tags: ["messages"],
      request: {
        params: Account,
        body: jsonBody({ chatMid: required(), lastMessageId: optional(z.string()) }),
      },
      responses: { 200: ok("結果", { lastMessageId: z.string().optional() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");

      try {
        const lastMessageId = await markAsRead(accountId, body.chatMid, body.lastMessageId);
        return success(c, { lastMessageId });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/read-batch",
      operationId: "markChatsReadBatch",
      summary: "複数チャットを一括既読",
      description: "Vyline 拡張。chatMid と lastMessageId が揃った target のみ処理する",
      tags: ["messages"],
      request: {
        params: Account,
        body: jsonBody({
          targets: z.array(
            object({ chatMid: optional(z.string()), lastMessageId: optional(z.string()) }),
            "required",
          ),
        }),
      },
      responses: {
        200: ok("{ ok, count }", { count: z.number() }),
        400: failure("有効な targets がない"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      const targets = body.targets
        .filter((target) => target.chatMid && target.lastMessageId)
        .map((target) => ({ chatMid: target.chatMid!, lastMessageId: target.lastMessageId! }));
      if (targets.length === 0) return fail(c, 400, "targets required");
      try {
        return success(c, { count: await markAsReadBatch(accountId, targets) });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/read-all",
      operationId: "markAllChatsRead",
      summary: "全チャットまたは指定チャットを一括既読",
      description: "Vyline 拡張。body は省略可能",
      tags: ["messages"],
      request: { params: Account, body: optionalBody({ chatMids: optional(z.array(z.string())) }) },
      responses: { 200: ok("{ ok, count }", { count: z.number() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        return success(c, { count: await markAllAsRead(accountId, body.chatMids) });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/getMessageReadRange/{chatMid}",
      operationId: "getMessageReadRange",
      summary: "既読情報取得",
      description: "LINE: TalkService.getMessageReadRange",
      tags: ["messages"],
      request: {
        params: AccountChat,
        query: object({
          ids: required().openapi({ description: "メッセージ ID（カンマ区切り、100 件まで）" }),
          force: flag(),
        }),
      },
      responses: { 200: okWith<ReadReceiptPayload>("既読範囲"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      const { ids, force } = c.req.valid("query");
      const messageIds = ids
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 100);

      if (messageIds.length === 0) {
        return fail(c, 400, "ids query required");
      }

      // 同一チャットでも要求する messageIds が違えば結果も違う。
      const inflightKey = `${accountId}:${chatMid}:${force ? "force:" : ""}${[...new Set(messageIds)].sort().join(",")}`;

      try {
        const existing = readReceiptInflight.get(inflightKey);
        const task =
          existing ??
          (() => {
            const p = (async (): Promise<ReadReceiptPayload> => {
              const result = await getReadReceiptsForChat(accountId, chatMid, messageIds, {
                force,
              });
              const payload: ReadReceiptPayload = {
                receipts: result.receipts,
                ...(result.peerReadUpTo ? { peerReadUpTo: result.peerReadUpTo } : {}),
                ...(result.memberReadWatermarks
                  ? { memberReadWatermarks: result.memberReadWatermarks }
                  : {}),
                ...(result.readSnapshotV4 ? { readSnapshotV4: result.readSnapshotV4 } : {}),
              };
              if (chatMid.startsWith("c") || chatMid.startsWith("r")) {
                try {
                  payload.memberMids = await fetchChatMemberMids(accountId, chatMid);
                } catch (err) {
                  log.debug({ accountId, chatMid, err }, "fetchChatMemberMids skipped");
                }
              }
              return payload;
            })();
            readReceiptInflight.set(inflightKey, p);
            void p
              .finally(() => {
                if (readReceiptInflight.get(inflightKey) === p) {
                  readReceiptInflight.delete(inflightKey);
                }
              })
              .catch(() => undefined);
            return p;
          })();
        const { receipts, peerReadUpTo, memberReadWatermarks, readSnapshotV4, memberMids } =
          await task;
        return success(c, {
          receipts,
          peerReadUpTo,
          memberReadWatermarks,
          readSnapshotV4,
          memberMids,
        });
      } catch (err) {
        return handleError(err, c);
      }
    },
  );
