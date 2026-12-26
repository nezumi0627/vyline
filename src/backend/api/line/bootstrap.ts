/**
 * api/line/bootstrap.ts — BFF (/api/line) ルート: 初期データ・メッセージ読取・イベント・メディア取得・エクスポート・連絡先照会
 *
 * api/line.ts が lineRouter にまとめる。
 */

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
import { handleError } from "./shared.js";
import { childLogger } from "../../logger.js";
import {
  Account,
  AccountChat,
  binary,
  createRoute,
  createRouter,
  errors,
  fail,
  failure,
  flag,
  integer,
  jsonBody,
  object,
  ok,
  okWith,
  optional,
  optionalBody,
  param,
  params,
  queryText,
  required,
  success,
  typed,
  z,
  type Result,
} from "../openapi.js";

const log = childLogger("bff:line");

// ─── GET /line/:accountId/events/stream ───────
// Talk Push バッファの新着を SSE で即時通知し、フロントの定期 events poll を置き換える。
// payload は流さず seq だけを通知する。本文は従来どおり fetchOperations で取得するため、
// ローカル削除フィルタ等の既存意味論を push 経路へ複製しないで済む。
// 途中のプロキシに無通信で切られないよう、heartbeat を 20s 間隔で送る。

const EVENTS_STREAM_HEARTBEAT_MS = 20_000;

type Message = Result<typeof fetchMessages>[number];

export const bootstrapRouter = createRouter()
  // ─── Chat safety locks ─────────────────────────
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/chat-locks",
      operationId: "getChatLocks",
      summary: "送信保護対象チャット一覧を取得",
      description: "Vyline 拡張。誤送信防止用のローカル設定",
      tags: ["chats"],
      request: { params: Account },
      responses: {
        200: ok("送信保護対象のチャット", { chatMids: z.array(z.string()) }),
        ...errors,
      },
    }),
    async (c) => {
      return success(c, { chatMids: await loadLockedChats(c.req.param("accountId")) });
    },
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/{accountId}/chat-locks/{chatMid}",
      operationId: "setChatLock",
      summary: "チャットの送信保護状態を更新",
      description: "Vyline 拡張。locked は必須 boolean",
      tags: ["chats"],
      request: { params: AccountChat, body: jsonBody({ locked: z.boolean() }) },
      responses: {
        200: ok("{ ok, locked, chatMids }", { locked: z.boolean(), chatMids: z.array(z.string()) }),
        400: failure("locked が boolean ではない"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      const body = c.req.valid("json");
      try {
        const chatMids = await setChatLocked(accountId, chatMid, body.locked);
        return success(c, { locked: body.locked, chatMids });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/profile ─────────────
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/getProfile",
      operationId: "getProfile",
      summary: "自分のプロフィール取得",
      description: "LINE: TalkService.getProfile",
      tags: ["session"],
      request: { params: Account },
      responses: {
        200: ok("プロフィール", { profile: typed<Result<typeof fetchProfile>>() }),
        401: failure("未ログイン"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const profile = await fetchProfile(accountId);
        return success(c, { profile });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/bootstrap ───────────
  // Desktop 相当: ローカル DB から即時 hydrate（RPC なし）
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/bootstrap",
      operationId: "bootstrap",
      summary: "起動時一括 hydrate（チャット + 直近メッセージ）",
      description: "Vyline 拡張。getAllChatMids + getPreviousMessagesV2WithRequest の複合",
      tags: ["chats"],
      request: { params: Account },
      responses: {
        200: okWith<Result<typeof fetchBootstrap> & { fromCache: boolean }>("BootstrapPayload"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const payload = await fetchBootstrap(accountId);
        return success(c, { ...payload, fromCache: true });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/chats ───────────────
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/getMessageBoxes",
      operationId: "getMessageBoxes",
      summary: "チャット一覧取得",
      description: "LINE: TalkService.getMessageBoxes",
      tags: ["chats"],
      request: {
        params: Account,
        query: object({ light: flag(), force: flag(), refresh: flag() }),
      },
      responses: {
        200: ok("Chat 配列", {
          chats: z.array(typed<Result<typeof fetchChats>[number]>()),
          fromCache: z.boolean(),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const query = c.req.valid("query");
        const chats = await fetchChats(accountId, query);
        return success(c, { chats, fromCache: !query.force });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/messages/:chatMid ───
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/getPreviousMessagesV2WithRequest/{chatMid}",
      operationId: "getPreviousMessagesV2WithRequest",
      summary: "メッセージ履歴取得（local-first + サーバ同期）",
      description: "LINE: TalkService.getPreviousMessagesV2WithRequest",
      tags: ["messages"],
      request: {
        params: AccountChat,
        query: object({
          limit: integer(30),
          force: flag(),
          local: flag(),
          beforeMessageId: queryText("このメッセージより前を取得"),
          beforeDeliveredTime: z
            .string()
            .optional()
            .openapi({ description: "Unix 時刻（ミリ秒）" }),
        }),
      },
      responses: {
        200: ok("Message 配列（降順）", {
          messages: z.array(typed<Message>()),
          hasMore: z.boolean(),
          fromCache: z.boolean().optional(),
          timedOut: z.boolean().optional(),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      const query = c.req.valid("query");
      const { force, local: localOnly } = query;
      // ネットワーク RPC は従来通り最大100件。ローカル chatdb の再入室復元だけは、
      // 前回ユーザーが見た深度を1回で戻せるよう上限を広げる。
      const limitMax = localOnly ? 10_000 : 100;
      const limit = Math.min(Math.max(1, query.limit), limitMax);
      const beforeMessageId = query.beforeMessageId || undefined;
      const beforeDeliveredTime = query.beforeDeliveredTime
        ? Number(query.beforeDeliveredTime)
        : undefined;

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
        return success(c, {
          messages,
          hasMore,
          fromCache: localOnly || (!force && !beforeMessageId),
        });
      } catch (err) {
        if (
          err instanceof Error &&
          (err.message.includes("timed out") || err.name === "TimeoutError")
        ) {
          return success(c, { messages: [], hasMore: false, timedOut: true });
        }
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/messages/{chatMid}/search",
      operationId: "searchMessages",
      summary: "チャット内メッセージ検索",
      description: "ローカルSQLite履歴を検索。正規表現は候補数を制限して実行する",
      tags: ["messages"],
      request: { params: AccountChat, query: object({ q: z.string().default(""), regex: flag() }) },
      responses: { 200: okWith<Result<typeof searchStoredMessages>>("検索結果"), ...errors },
    }),
    async (c) => {
      const { accountId, chatMid } = c.req.param();
      const { q: query, regex } = c.req.valid("query");
      try {
        const result = await searchStoredMessages(accountId, chatMid, query, regex);
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/chatdb/rebuild ────
  // 既存DBを退避して、復元・同期混在後の時系列と最新チャット要約を正規化する。
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/chatdb/rebuild",
      operationId: "rebuildChatDatabase",
      summary: "ローカルチャット DB を再構築",
      description: "Vyline 拡張。復元・同期混在後の時系列と最新チャット要約を正規化する",
      tags: ["chats"],
      request: { params: Account },
      responses: { 200: okWith<Result<typeof rebuildAccountChatDb>>("再構築結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        return success(c, { ...(await rebuildAccountChatDb(accountId)) });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/events/poll ─────────
  // Talk Push バッファから新着メッセージを取得（フロント定期 poll 用）
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/fetchOperations",
      operationId: "fetchOperations",
      summary: "イベントポーリング（Talk Push バッファから取得）",
      description: "Vyline 拡張。LINE long-polling (fetchOperations) 相当の差分取得",
      tags: ["session"],
      request: { params: Account, query: object({ cursor: integer(0) }) },
      responses: { 200: okWith<Result<typeof pollTalkEvents>>("イベント配列"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { cursor } = c.req.valid("query");
      try {
        const {
          cursor: next,
          events,
          reset,
          seq,
        } = await pollTalkEvents(accountId, Number.isFinite(cursor) ? cursor : 0);
        return success(c, { cursor: next, events, reset, seq });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/events/stream",
      operationId: "eventsStream",
      summary: "イベント新着の SSE push 通知（seq のみ。本文は fetchOperations で取得）",
      description: "Vyline 拡張。イベントの定期ポーリングを置き換える text/event-stream",
      tags: ["session"],
      request: { params: Account },
      responses: {
        200: binary(
          "SSE ストリーム（hello / events / heartbeat frame。data は { seq }）",
          "text/event-stream",
        ),
        ...errors,
      },
    }),
    (c) => {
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
    },
  )
  // ─── GET /line/:accountId/messages/:chatMid/delta ───
  // after より新しいメッセージのみ（Push 取りこぼし fallback）
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/getMessageDelta/{chatMid}",
      operationId: "getMessageDelta",
      summary: "メッセージ差分同期",
      description: "Vyline 拡張。visibility change 時の手動差分同期用",
      tags: ["messages"],
      request: { params: AccountChat, query: object({ after: required(), limit: integer(25) }) },
      responses: { 200: ok("差分", { messages: z.array(typed<Message>()) }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      const query = c.req.valid("query");
      const limit = Math.min(Math.max(1, query.limit), 50);

      try {
        const messages = await fetchMessagesSince(accountId, chatMid, query.after, limit);
        return success(c, { messages });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/media/:chatMid/:messageId ───
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/media/{chatMid}/{messageId}",
      operationId: "downloadMediaByE2EE",
      summary: "メディア取得（キャッシュ → OBS → RPC フォールバック）",
      description: "LINE OBS: downloadMediaByE2EE",
      tags: ["media"],
      request: {
        params: Account.extend({ chatMid: params.chatMid, messageId: params.messageId }),
        query: object({
          preview: z
            .string()
            .default("1")
            .openapi({ enum: ["0", "1"], description: "0 なら原寸" }),
        }),
      },
      responses: {
        200: binary("バイナリ"),
        401: failure("未ログイン"),
        422: failure("取得不能（期限切れ等）"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      const messageId = c.req.param("messageId");
      const preview = c.req.valid("query").preview !== "0";

      try {
        const [visible] = await filterLocallyDeletedMessages(accountId, chatMid, [
          { id: messageId },
        ]);
        if (!visible) return fail(c, 404, "message deleted");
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
          return fail(c, 401, "not logged in");
        }
        // 復号不能は 422（UI はプレースホルダ表示）。500 連打を避ける
        log.warn({ accountId, chatMid, messageId, err }, "media fetch failed");
        return fail(c, 422, "media unavailable");
      }
    },
  )
  // ─── GET /line/:accountId/export/:chatMid ─────
  // format=json|txt — fetchMessages 経由で復号済み履歴をダウンロード
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/export/{chatMid}",
      operationId: "exportChat",
      summary: "チャットエクスポート",
      description: "Vyline 拡張",
      tags: ["chats"],
      request: {
        params: AccountChat,
        query: object({
          format: z
            .string()
            .toLowerCase()
            .pipe(z.enum(["json", "txt"]))
            .default("json"),
          limit: integer(200),
        }),
      },
      responses: { 200: binary("エクスポートデータ", "application/octet-stream"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      const { format, ...query } = c.req.valid("query");
      const limit = Math.min(Math.max(1, query.limit), 500);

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
    },
  )
  // ─── GET /line/:accountId/contact/:targetMid ──
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/getContact/{targetMid}",
      operationId: "getContact",
      summary: "連絡先プロフィール取得",
      description: "LINE: getContactsV3（u*）/ getChat（c*/r*）",
      tags: ["contacts"],
      request: { params: Account.extend({ targetMid: param("対象ユーザー / チャット MID") }) },
      responses: {
        200: ok("連絡先情報", {
          profile: typed<NonNullable<Result<typeof fetchContactProfile>>>(),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const targetMid = c.req.param("targetMid");
      try {
        const profile = await fetchContactProfile(accountId, targetMid);
        if (!profile) return fail(c, 404, "contact not found");
        return success(c, { profile });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/contacts/{mid}/add",
      operationId: "addFriendByMid",
      summary: "MIDから友だち追加",
      description: "LINE: RelationService.addFriendByMid",
      tags: ["contacts"],
      request: {
        params: Account.extend({ mid: param("対象ユーザー MID") }),
        body: optionalBody({ reference: optional(z.string()) }),
      },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const mid = c.req.param("mid");
      const body = c.req.valid("json");
      try {
        await addFriendByMid(accountId, mid, body.reference);
        return success(c);
      } catch (err) {
        return handleError(err, c);
      }
    },
  );
