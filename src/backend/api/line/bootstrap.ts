/**
 * api/line/bootstrap.ts — BFF (/api/line) ルート: 初期データ・メッセージ読取・イベント・メディア取得・エクスポート・連絡先照会
 *
 * api/line.ts が lineRouter にまとめる。
 */

import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { getSubdeviceSession } from "../../storage/subdeviceStore.js";
import {
  isLanRemoteRequest,
  subdeviceBearer,
  subdeviceInstallationId,
} from "../lanSubdeviceAuth.js";
import {
  readMediaStorage,
  removeMediaStorageEntry,
  writeMediaStorage,
} from "../../storage/mediaStorage.js";
import {
  filterLocallyDeletedMessages,
  rebuildAccountChatDb,
  searchStoredMessages,
} from "../../storage/chatStore.js";
import {
  fetchProfile,
  fetchContactProfile,
  addFriendByMid,
  fetchChats,
  fetchBootstrap,
  fetchMessages,
  fetchMessagesSince,
  pollTalkEvents,
  subscribeTalkEventSeqs,
  talkEventBufferSeq,
  fetchMessageMedia,
  NotLoggedInError,
  loadLockedChats,
  setChatLocked,
} from "../../service/lineService.js";
import { jsonBody, queryOf } from "../jsonBody.js";
import { handleError } from "./shared.js";
import { childLogger } from "../../logger.js";

const log = childLogger("bff:line");

// ─── GET /line/:accountId/events/stream ───────
// Talk Push バッファの新着を SSE で即時通知し、フロントの定期 events poll を置き換える。
// payload は流さず seq だけを通知する。本文は従来どおり fetchOperations で取得するため、
// ローカル削除フィルタ等の既存意味論を push 経路へ複製しないで済む。
// 途中のプロキシに無通信で切られないよう、heartbeat を 20s 間隔で送る。

const EVENTS_STREAM_HEARTBEAT_MS = 20_000;

// 画面から送る値の型
type ChatsQuery = { light?: "1" | undefined; refresh?: "1" | undefined; force?: "1" | undefined };
type HistoryQuery = {
  limit: string;
  beforeMessageId?: string | undefined;
  beforeDeliveredTime?: string | undefined;
  force?: "1" | undefined;
  local?: "1" | undefined;
};
type SearchQuery = { q: string; regex?: "1" | undefined };
type DeltaQuery = { after: string; limit: string };

export const bootstrapRouter = new Hono()
  // ─── Chat safety locks ─────────────────────────
  .get("/:accountId/chat-locks", async (c) => {
    return c.json({ ok: true, chatMids: await loadLockedChats(c.req.param("accountId")) });
  })
  .put("/:accountId/chat-locks/:chatMid", jsonBody<{ locked: boolean }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    const body = await c.req.json<{ locked?: boolean }>();
    if (typeof body.locked !== "boolean") {
      return c.json({ ok: false, error: "locked must be boolean" }, 400);
    }
    try {
      const chatMids = await setChatLocked(accountId, chatMid, body.locked);
      return c.json({ ok: true, locked: body.locked, chatMids });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/profile ─────────────
  .get("/:accountId/getProfile", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const profile = await fetchProfile(accountId);
      return c.json({ ok: true, profile });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/bootstrap ───────────
  // Desktop 相当: ローカル DB から即時 hydrate（RPC なし）
  .get("/:accountId/bootstrap", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const payload = await fetchBootstrap(accountId);
      return c.json({
        ok: true,
        ...payload,
        fromCache: true,
      });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/chats ───────────────
  .get("/:accountId/getMessageBoxes", queryOf<ChatsQuery>(), async (c) => {
    const accountId = c.req.param("accountId");
    const light = c.req.query("light") === "1";
    const force = c.req.query("force") === "1";
    const refresh = c.req.query("refresh") === "1";
    try {
      const chats = await fetchChats(accountId, { light, force, refresh });
      return c.json({
        ok: true,
        chats,
        fromCache: !force,
      });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/messages/:chatMid ───
  .get(
    "/:accountId/getPreviousMessagesV2WithRequest/:chatMid",
    queryOf<HistoryQuery>(),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      const limitParam = Number(c.req.query("limit") ?? "30");
      const localOnly = c.req.query("local") === "1";
      // ネットワーク RPC は従来通り最大100件。ローカル chatdb の再入室復元だけは、
      // 前回ユーザーが見た深度を1回で戻せるよう上限を広げる。
      const limitMax = localOnly ? 10_000 : 100;
      const limit = Math.min(Math.max(1, limitParam), limitMax);
      const beforeMessageId = c.req.query("beforeMessageId") || undefined;
      const beforeDeliveredTimeRaw = c.req.query("beforeDeliveredTime");
      const beforeDeliveredTime = beforeDeliveredTimeRaw
        ? Number(beforeDeliveredTimeRaw)
        : undefined;
      const force = c.req.query("force") === "1";

      try {
        const fetchOpts: {
          beforeMessageId?: string;
          beforeDeliveredTime?: number;
          force?: boolean;
          localOnly?: boolean;
        } = {};
        if (beforeMessageId) fetchOpts.beforeMessageId = beforeMessageId;
        if (beforeDeliveredTime != null && Number.isFinite(beforeDeliveredTime)) {
          fetchOpts.beforeDeliveredTime = beforeDeliveredTime;
        }
        if (force) fetchOpts.force = true;
        if (localOnly) fetchOpts.localOnly = true;
        const fetchLimit = localOnly ? limit + 1 : limit;
        const fetched = await fetchMessages(accountId, chatMid, fetchLimit, fetchOpts);
        const hasMore = localOnly ? fetched.length > limit : fetched.length >= limit;
        const messages = localOnly && fetched.length > limit ? fetched.slice(0, limit) : fetched;
        return c.json({
          ok: true,
          messages,
          hasMore,
          fromCache: localOnly || (!force && !beforeMessageId),
        });
      } catch (err) {
        if (
          err instanceof Error &&
          (err.message.includes("timed out") || err.name === "TimeoutError")
        ) {
          return c.json({ ok: true, messages: [], hasMore: false, timedOut: true });
        }
        return handleError(err, c);
      }
    },
  )
  .get("/:accountId/messages/:chatMid/search", queryOf<SearchQuery>(), async (c) => {
    const { accountId, chatMid } = c.req.param();
    const query = c.req.query("q") ?? "";
    const regex = c.req.query("regex") === "1";
    try {
      const result = await searchStoredMessages(accountId, chatMid, query, regex);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/chatdb/rebuild ────
  // 既存DBを退避して、復元・同期混在後の時系列と最新チャット要約を正規化する。
  .post("/:accountId/chatdb/rebuild", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      return c.json({ ok: true, ...(await rebuildAccountChatDb(accountId)) });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/events/poll ─────────
  // Talk Push バッファから新着メッセージを取得（フロント定期 poll 用）
  .get("/:accountId/fetchOperations", queryOf<{ cursor: string }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const cursor = Number(c.req.query("cursor") ?? "0");
    try {
      const {
        cursor: next,
        events,
        reset,
        seq,
      } = await pollTalkEvents(accountId, Number.isFinite(cursor) ? cursor : 0);
      return c.json({ ok: true, cursor: next, events, reset, seq });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/events/stream", (c) => {
    const accountId = c.req.param("accountId");
    // nginx 等のプロキシ配下で SSE がバッファされないようにする標準ヘッダ。
    c.header("X-Accel-Buffering", "no");
    // LAN のサブデバイス接続は middleware が接続時にしか認証しないため、
    // ブロック/削除された端末へ通知し続けないよう heartbeat ごとに再検証する。
    const lanRemote = isLanRemoteRequest(c);
    const lanBearer = lanRemote ? subdeviceBearer(c) : "";
    const lanInstallationId = lanRemote ? subdeviceInstallationId(c) : undefined;
    return streamSSE(c, async (stream) => {
      let closed = false;
      stream.onAbort(() => {
        closed = true;
      });
      // writeSSE はクライアントが読むまで解決しない（TransformStream backpressure）ため、
      // hello より先に購読を開始して通知漏れの race を潰す。writer.write は呼び出し順に
      // 直列化されるので frame 順序は hello → events に保たれる。
      const unsubscribe = subscribeTalkEventSeqs(accountId, (seq) => {
        if (closed) return;
        void stream.writeSSE({ event: "events", data: JSON.stringify({ seq }) });
      });
      await stream.writeSSE({
        event: "hello",
        data: JSON.stringify({ seq: talkEventBufferSeq(accountId) }),
      });
      try {
        while (!closed && !stream.aborted) {
          await stream.sleep(EVENTS_STREAM_HEARTBEAT_MS);
          if (closed || stream.aborted) break;
          if (lanRemote && !(await getSubdeviceSession(lanBearer, lanInstallationId))) break;
          await stream.writeSSE({
            event: "heartbeat",
            data: JSON.stringify({ seq: talkEventBufferSeq(accountId) }),
          });
        }
      } finally {
        unsubscribe();
      }
    });
  })
  // ─── GET /line/:accountId/messages/:chatMid/delta ───
  // after より新しいメッセージのみ（Push 取りこぼし fallback）
  .get("/:accountId/getMessageDelta/:chatMid", queryOf<DeltaQuery>(), async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    const after = c.req.query("after") ?? "";
    const limitParam = Number(c.req.query("limit") ?? "25");
    const limit = Math.min(Math.max(1, limitParam), 50);

    if (!after) {
      return c.json({ ok: false, error: "after query required" }, 400);
    }

    try {
      const messages = await fetchMessagesSince(accountId, chatMid, after, limit);
      return c.json({ ok: true, messages });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/media/:chatMid/:messageId ───
  .get("/:accountId/media/:chatMid/:messageId", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    const messageId = c.req.param("messageId");
    const preview = (c.req.query("preview") ?? "1") !== "0";

    try {
      const [visible] = await filterLocallyDeletedMessages(accountId, chatMid, [{ id: messageId }]);
      if (!visible) return c.json({ ok: false, error: "message deleted" }, 404);
      // サーバー側の永続保存を優先（端末乗り換え後もメディアを保持）
      const cached = await readMediaStorage(accountId, chatMid, messageId);
      // Older versions stored video thumbnails under the original media key.
      // An explicit original request must not serve that image as the video.
      if (cached && !(preview === false && cached.contentType.startsWith("image/"))) {
        return new Response(cached.buf as unknown as BodyInit, {
          status: 200,
          headers: {
            "Content-Type": cached.contentType,
            "Cache-Control": "private, max-age=604800, immutable",
            "X-Vyline-Media-Cache": "HIT",
          },
        });
      }
      if (cached && !preview && cached.contentType.startsWith("image/")) {
        await removeMediaStorageEntry(accountId, chatMid, messageId);
      }
      const { bytes, contentType } = await fetchMessageMedia(
        accountId,
        chatMid,
        messageId,
        preview,
      );
      // Finish the durable write before returning so logout/backup cannot race
      // the background file handle or observe a partially persisted attachment.
      await writeMediaStorage(accountId, chatMid, messageId, bytes, contentType);
      return new Response(bytes as unknown as BodyInit, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Cache-Control": "private, max-age=3600",
        },
      });
    } catch (err) {
      if (err instanceof NotLoggedInError) {
        return c.json({ ok: false, error: "not logged in" }, 401);
      }
      // 復号不能は 422（UI はプレースホルダ表示）。500 連打を避ける
      log.warn({ accountId, chatMid, messageId, err }, "media fetch failed");
      return c.json({ ok: false, error: "media unavailable" }, 422);
    }
  })
  // ─── GET /line/:accountId/export/:chatMid ─────
  // format=json|txt — fetchMessages 経由で復号済み履歴をダウンロード
  .get("/:accountId/export/:chatMid", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    const format = (c.req.query("format") ?? "json").toLowerCase();
    const limitParam = Number(c.req.query("limit") ?? "200");
    const limit = Math.min(Math.max(1, limitParam), 500);

    if (format !== "json" && format !== "txt") {
      return c.json({ ok: false, error: "format must be json or txt" }, 400);
    }

    try {
      const messages = await fetchMessages(accountId, chatMid, limit);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const filename = `vyline-${chatMid.slice(0, 12)}-${stamp}.${format}`;

      if (format === "txt") {
        const lines = messages
          .slice()
          .sort((a, b) => a.createdTime - b.createdTime)
          .map((m) => {
            const ts = new Date(m.createdTime).toISOString();
            const who = m.isMyMessage ? "me" : m.from;
            const body = m.text ?? `[${m.contentType}]`;
            return `[${ts}] ${who}: ${body}`;
          });
        const body = lines.join("\n") + (lines.length ? "\n" : "");
        c.header("Content-Type", "text/plain; charset=utf-8");
        c.header("Content-Disposition", `attachment; filename="${filename}"`);
        return c.body(body);
      }

      const payload = {
        ok: true as const,
        exportedAt: new Date().toISOString(),
        accountId,
        chatMid,
        count: messages.length,
        messages: messages.slice().sort((a, b) => a.createdTime - b.createdTime),
      };
      c.header("Content-Type", "application/json; charset=utf-8");
      c.header("Content-Disposition", `attachment; filename="${filename}"`);
      return c.body(JSON.stringify(payload, null, 2));
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/contact/:targetMid ──
  .get("/:accountId/getContact/:targetMid", async (c) => {
    const accountId = c.req.param("accountId");
    const targetMid = c.req.param("targetMid");
    try {
      const profile = await fetchContactProfile(accountId, targetMid);
      if (!profile) return c.json({ ok: false, error: "contact not found" }, 404);
      return c.json({ ok: true, profile });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/contacts/:mid/add", jsonBody<{ reference?: string }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const mid = c.req.param("mid");
    const body = await c.req
      .json<{ reference?: string }>()
      .catch((): { reference?: string } => ({}));
    try {
      await addFriendByMid(accountId, mid, body.reference);
      return c.json({ ok: true });
    } catch (err) {
      return handleError(err, c);
    }
  });
