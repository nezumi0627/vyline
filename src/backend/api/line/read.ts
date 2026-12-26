/**
 * api/line/read.ts — BFF (/api/line) ルート: 既読・既読範囲（重複抑止つき）
 *
 * api/line.ts が lineRouter にまとめる。
 */

import { Hono } from "hono";
import {
  markAsRead,
  markAllAsRead,
  markAsReadBatch,
  getReadReceiptsForChat,
  fetchChatMemberMids,
} from "../../service/lineService.js";
import { jsonBody, queryOf } from "../jsonBody.js";
import { handleError } from "./shared.js";
import { childLogger } from "../../logger.js";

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

// 画面から送る値の型
type ReadTarget = { chatMid: string; lastMessageId?: string | undefined };
type ReadBatch = { targets: Array<{ chatMid: string; lastMessageId: string }> };
type ReadRangeQuery = { ids: string; force?: "1" | undefined };

export const readRouter = new Hono()
  // ─── POST /line/:accountId/read ───────────────
  .post("/:accountId/sendChatChecked", jsonBody<ReadTarget>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{ chatMid?: string; lastMessageId?: string }>();

    if (!body.chatMid) {
      return c.json({ ok: false, error: "chatMid required" }, 400);
    }

    try {
      const lastMessageId = await markAsRead(accountId, body.chatMid, body.lastMessageId);
      return c.json({ ok: true, lastMessageId });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/read-batch", jsonBody<ReadBatch>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      targets?: Array<{ chatMid?: string; lastMessageId?: string }>;
    }>();
    const targets = (body.targets ?? [])
      .filter((target) => target.chatMid && target.lastMessageId)
      .map((target) => ({ chatMid: target.chatMid!, lastMessageId: target.lastMessageId! }));
    if (targets.length === 0) return c.json({ ok: false, error: "targets required" }, 400);
    try {
      return c.json({ ok: true, count: await markAsReadBatch(accountId, targets) });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/read-all", jsonBody<{ chatMids?: string[] | undefined }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req
      .json<{ chatMids?: string[] }>()
      .catch(() => ({}) as { chatMids?: string[] });
    try {
      return c.json({ ok: true, count: await markAllAsRead(accountId, body.chatMids) });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/getMessageReadRange/:chatMid", queryOf<ReadRangeQuery>(), async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    const idsParam = c.req.query("ids") ?? "";
    const force = c.req.query("force") === "1";
    const messageIds = idsParam
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 100);

    if (messageIds.length === 0) {
      return c.json({ ok: false, error: "ids query required" }, 400);
    }

    // 同一チャットでも要求する messageIds が違えば結果も違う。
    const inflightKey = `${accountId}:${chatMid}:${force ? "force:" : ""}${[...new Set(messageIds)].sort().join(",")}`;

    try {
      const existing = readReceiptInflight.get(inflightKey);
      const task =
        existing ??
        (() => {
          const p = (async (): Promise<ReadReceiptPayload> => {
            const result = await getReadReceiptsForChat(accountId, chatMid, messageIds, { force });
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
      return c.json({
        ok: true,
        receipts,
        peerReadUpTo,
        memberReadWatermarks,
        readSnapshotV4,
        memberMids,
      });
    } catch (err) {
      return handleError(err, c);
    }
  });
