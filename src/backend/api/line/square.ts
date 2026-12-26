import {
  getSquareFeatureStatus,
  getSquareFeatureStore,
  createPrivateSquare,
  listSquareAnnouncements,
  readSquareAnnouncementsCache,
  createSquareAnnouncement,
  deleteSquareAnnouncement,
  getSquareInvitationUrl,
  loadSquareThreadContext,
  joinSquareThreadForAccount,
  listSquareMembers,
  loadSquareMediaPreview,
  listSquareMessages,
  loadSquareOverview,
  readSquareCacheForGeneration,
  sendSquareText,
  sendSquareSticker,
  markSquareMessageAsRead,
  reactToSquareMessage,
  searchSquareCatalog,
  sendSquareThreadText,
  setSquareFeatureEnabled,
} from "../../service/squareService.js";
import { SquareDisabledError } from "../../service/squareFeatureGate.js";
import { fetchLinkPreview, readLinkPreviewImage } from "../../service/linkPreviewService.js";
import { getClient } from "../../line/clientManager.js";
import { handleError } from "./shared.js";
import {
  Account,
  binary,
  createRoute,
  createRouter,
  errors,
  fail,
  failure,
  integer,
  json,
  jsonBody,
  object,
  ok,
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

const Room = Account.extend({ roomId: param("ルーム MID") });
const RoomMessage = Room.extend({ messageId: params.messageId });
const Thread = Room.extend({ threadMid: param("スレッド MID") });
const threadMid = optional(z.string().max(512));
const Sent = typed<Extract<Result<typeof sendSquareText>, { ok: true }>>();
type Cache = ReturnType<typeof readSquareCacheForGeneration>;

export const squareRouter = createRouter()
  // OpenChat / Square is an explicitly opted-in, separate transport and database.
  // The status/enable endpoints are local-only; no Square RPC occurs until a caller
  // uses overview/messages/send after enabling the feature.
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/square/status",
      operationId: "getSquareStatus",
      summary: "OpenChat（Beta）の状態取得",
      tags: ["square"],
      request: { params: Account },
      responses: { 200: json("結果", typed<Result<typeof getSquareFeatureStatus>>()), ...errors },
    }),
    (c) => c.json(getSquareFeatureStatus(c.req.param("accountId")), 200),
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/square/enable",
      operationId: "enableSquare",
      summary: "OpenChat（Beta）を有効にする",
      tags: ["square"],
      request: { params: Account, body: jsonBody({ enabled: z.literal(true) }) },
      responses: { 200: json("結果", typed<Result<typeof setSquareFeatureEnabled>>()), ...errors },
    }),
    async (c) => {
      return c.json(await setSquareFeatureEnabled(c.req.param("accountId"), true), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/square/disable",
      operationId: "disableSquare",
      summary: "OpenChat（Beta）を無効にする",
      tags: ["square"],
      request: { params: Account },
      responses: { 200: json("結果", typed<Result<typeof setSquareFeatureEnabled>>()), ...errors },
    }),
    async (c) => c.json(await setSquareFeatureEnabled(c.req.param("accountId"), false), 200),
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/square/overview",
      operationId: "getSquareOverview",
      summary: "参加中の OpenChat とルームの一覧取得",
      description: "取得に失敗したときは、保存済みの一覧を stale: true を付けて返す",
      tags: ["square"],
      request: { params: Account },
      responses: {
        200: json(
          "結果",
          typed<
            | Result<typeof loadSquareOverview>
            | (Extract<Cache, { rooms: unknown }> & { stale: boolean; warning: string })
          >(),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        const store = getSquareFeatureStore(accountId);
        const generation = store.getGeneration();
        try {
          return c.json(await loadSquareOverview(accountId, client), 200);
        } catch (error) {
          const cached = readSquareCacheForGeneration(store, generation);
          if (cached.rooms && (cached.rooms.length > 0 || cached.squares.length > 0)) {
            return c.json(
              {
                ...cached,
                stale: true,
                warning: "Square refresh failed; showing cached data",
              },
              200,
            );
          }
          throw error;
        }
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/square/create",
      operationId: "createSquare",
      summary: "OpenChat を作成",
      tags: ["square"],
      request: {
        params: Account,
        body: jsonBody({
          name: z.string().trim().min(1).max(100),
          description: optional(z.string().max(1000)),
        }),
      },
      responses: { 200: json("結果", typed<Result<typeof createPrivateSquare>>()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(
          await createPrivateSquare(accountId, body.name, body.description ?? "", client),
          200,
        );
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/square/rooms/{roomId}/announcements",
      operationId: "getSquareAnnouncements",
      summary: "アナウンス一覧取得",
      tags: ["square"],
      request: { params: Room },
      responses: {
        200: json(
          "結果",
          typed<
            Result<typeof listSquareAnnouncements> | ReturnType<typeof readSquareAnnouncementsCache>
          >(),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        try {
          return c.json(
            await listSquareAnnouncements(accountId, c.req.param("roomId"), client),
            200,
          );
        } catch (error) {
          const cached = readSquareAnnouncementsCache(accountId, c.req.param("roomId"));
          if (cached.announcements.length > 0) return c.json(cached, 200);
          throw error;
        }
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/square/rooms/{roomId}/invitation",
      operationId: "getSquareInvitationUrl",
      summary: "招待 URL 取得",
      tags: ["square"],
      request: { params: Room },
      responses: { 200: json("結果", typed<Result<typeof getSquareInvitationUrl>>()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await getSquareInvitationUrl(accountId, c.req.param("roomId"), client), 200);
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/square/rooms/{roomId}/announcements",
      operationId: "createSquareAnnouncement",
      summary: "アナウンス作成",
      tags: ["square"],
      request: { params: Room, body: jsonBody({ messageId: required().max(512) }) },
      responses: { 200: json("結果", typed<Result<typeof createSquareAnnouncement>>()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(
          await createSquareAnnouncement(accountId, c.req.param("roomId"), body.messageId, client),
          200,
        );
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/square/rooms/{roomId}/announcements/{announcementSeq}",
      operationId: "deleteSquareAnnouncement",
      summary: "アナウンス削除",
      tags: ["square"],
      request: { params: Room.extend({ announcementSeq: param("アナウンス連番") }) },
      responses: { 200: json("結果", typed<Result<typeof deleteSquareAnnouncement>>()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(
          await deleteSquareAnnouncement(
            accountId,
            c.req.param("roomId"),
            c.req.param("announcementSeq"),
            client,
          ),
          200,
        );
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/square/search",
      operationId: "searchSquares",
      summary: "OpenChat を検索",
      tags: ["square"],
      request: {
        params: Account,
        query: object({
          q: z
            .string({ error: "required" })
            .max(100)
            .refine((value) => value.trim().length >= 2, "must contain 2 to 100 characters"),
        }),
      },
      responses: {
        200: json("結果", typed<Extract<Result<typeof searchSquareCatalog>, { ok: true }>>()),
        429: failure("検索の間隔が短すぎる"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { q: query } = c.req.valid("query");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        const result = await searchSquareCatalog(accountId, query, client);
        return result.ok ? c.json(result, 200) : c.json(result, 429);
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/square/rooms/{roomId}/messages",
      operationId: "getSquareMessages",
      summary: "メッセージ履歴取得",
      description: "取得に失敗したときは、保存済みの履歴を stale: true を付けて返す",
      tags: ["square"],
      request: {
        params: Room,
        query: object({ limit: integer(50, "1〜100"), threadMid: z.string().max(512).optional() }),
      },
      responses: {
        200: json(
          "結果",
          typed<
            | Result<typeof listSquareMessages>
            | (Extract<Cache, { messages: unknown }> & { roomId: string; stale: boolean })
          >(),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { limit, ...query } = c.req.valid("query");
      const threadMid = query.threadMid || undefined;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        return fail(c, 400, "limit must be between 1 and 100");
      }
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        const store = getSquareFeatureStore(accountId);
        const generation = store.getGeneration();
        try {
          return c.json(
            await listSquareMessages(accountId, c.req.param("roomId"), client, limit, threadMid),
            200,
          );
        } catch (error) {
          const cached = readSquareCacheForGeneration(
            store,
            generation,
            c.req.param("roomId"),
            threadMid,
          );
          if (cached.messages && cached.messages.length > 0)
            return c.json({ ...cached, roomId: c.req.param("roomId"), stale: true }, 200);
          throw error;
        }
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/square/rooms/{roomId}/messages",
      operationId: "sendSquareMessage",
      summary: "テキスト送信",
      tags: ["square"],
      request: {
        params: Room,
        body: jsonBody({
          operationId: z.string(),
          text: z
            .string()
            .max(5000)
            .refine((value) => value.trim() !== "", "required"),
        }),
      },
      responses: {
        200: json("結果", Sent),
        409: failure("送信できなかった"),
        429: failure("送信の間隔が短すぎる"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        const result = await sendSquareText(
          accountId,
          c.req.param("roomId"),
          body.operationId,
          body.text,
          client,
        );
        if (result.ok) return c.json(result, 200);
        return result.error === "SQUARE_SEND_RATE_LIMIT"
          ? c.json(result, 429)
          : c.json(result, 409);
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/square/rooms/{roomId}/stickers",
      operationId: "sendSquareSticker",
      summary: "スタンプ送信",
      tags: ["square"],
      request: {
        params: Room,
        body: jsonBody({
          operationId: z.string(),
          packageId: z.string(),
          stickerId: z.string(),
          isPremium: optional(z.boolean()),
        }),
      },
      responses: {
        200: json("結果", Sent),
        409: failure("送信できなかった"),
        429: failure("送信の間隔が短すぎる"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        const result = await sendSquareSticker(
          accountId,
          c.req.param("roomId"),
          body.operationId,
          body.packageId,
          body.stickerId,
          body.isPremium === true,
          client,
        );
        if (!result.ok)
          return result.error === "SQUARE_SEND_RATE_LIMIT"
            ? c.json(result, 429)
            : c.json(result, 409);
        return c.json(result, 200);
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/square/rooms/{roomId}/messages/{messageId}/read",
      operationId: "markSquareMessageAsRead",
      summary: "既読送信",
      tags: ["square"],
      request: { params: RoomMessage, body: optionalBody({ threadMid: threadMid }) },
      responses: { 200: json("結果", typed<Result<typeof markSquareMessageAsRead>>()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const roomId = c.req.param("roomId");
      const messageId = c.req.param("messageId");
      const body = c.req.valid("json");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(
          await markSquareMessageAsRead(accountId, roomId, messageId, client, body.threadMid),
          200,
        );
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/square/rooms/{roomId}/messages/{messageId}/reactions",
      operationId: "reactToSquareMessage",
      summary: "リアクション送信",
      tags: ["square"],
      request: {
        params: RoomMessage,
        body: jsonBody({
          reaction: z.enum(["NICE", "LOVE", "FUN", "AMAZING", "SAD", "OMG"]),
          threadMid: threadMid,
        }),
      },
      responses: { 200: json("結果", typed<Result<typeof reactToSquareMessage>>()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const roomId = c.req.param("roomId");
      const messageId = c.req.param("messageId");
      const body = c.req.valid("json");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(
          await reactToSquareMessage(
            accountId,
            roomId,
            messageId,
            body.reaction,
            client,
            body.threadMid,
          ),
          200,
        );
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/square/rooms/{roomId}/threads/{threadMid}/messages",
      operationId: "sendSquareThreadMessage",
      summary: "スレッドへテキスト送信",
      tags: ["square"],
      request: {
        params: Thread,
        body: jsonBody({
          operationId: z.string(),
          text: z
            .string()
            .max(5000)
            .refine((value) => value.trim() !== "", "required"),
        }),
      },
      responses: {
        200: json("結果", typed<Extract<Result<typeof sendSquareThreadText>, { ok: true }>>()),
        409: failure("送信できなかった"),
        429: failure("送信の間隔が短すぎる"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const roomId = c.req.param("roomId");
      const threadMid = c.req.param("threadMid");
      const body = c.req.valid("json");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        const result = await sendSquareThreadText(
          accountId,
          roomId,
          threadMid,
          body.operationId,
          body.text,
          client,
        );
        if (result.ok) return c.json(result, 200);
        return result.error === "SQUARE_SEND_RATE_LIMIT"
          ? c.json(result, 429)
          : c.json(result, 409);
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/square/rooms/{roomId}/threads/{threadMid}",
      operationId: "getSquareThread",
      summary: "スレッド取得",
      tags: ["square"],
      request: { params: Thread },
      responses: { 200: json("結果", typed<Result<typeof loadSquareThreadContext>>()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const roomId = c.req.param("roomId");
      const threadMid = c.req.param("threadMid");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await loadSquareThreadContext(accountId, roomId, threadMid, client), 200);
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/square/rooms/{roomId}/members",
      operationId: "getSquareMembers",
      summary: "メンバー一覧取得",
      tags: ["square"],
      request: {
        params: Room,
        query: object({
          limit: integer(100, "1〜100"),
          cursor: queryText("ページング cursor", 4096),
        }),
      },
      responses: { 200: json("結果", typed<Result<typeof listSquareMembers>>()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { limit, cursor } = c.req.valid("query");
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        return fail(c, 400, "limit must be between 1 and 100");
      }
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(
          await listSquareMembers(
            accountId,
            c.req.param("roomId"),
            client,
            cursor || undefined,
            limit,
          ),
          200,
        );
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/square/rooms/{roomId}/messages/{messageId}/media-preview",
      operationId: "getSquareMediaPreview",
      summary: "メディアのプレビュー取得",
      tags: ["square"],
      request: { params: RoomMessage },
      responses: { 200: binary("プレビュー画像"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        const preview = await loadSquareMediaPreview(
          accountId,
          c.req.param("roomId"),
          c.req.param("messageId"),
          client,
        );
        return new Response(preview.bytes, {
          status: 200,
          headers: {
            "Content-Type": preview.mediaType,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
          },
        });
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/square/rooms/{roomId}/threads/{threadMid}/join",
      operationId: "joinSquareThread",
      summary: "スレッドに参加",
      tags: ["square"],
      request: { params: Thread },
      responses: {
        200: json("結果", typed<Result<typeof joinSquareThreadForAccount>>()),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const roomId = c.req.param("roomId");
      const threadMid = c.req.param("threadMid");
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await joinSquareThreadForAccount(accountId, roomId, threadMid, client), 200);
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/link-preview",
      operationId: "getLinkPreview",
      summary: "URLプレビュー取得",
      description: "Vyline拡張。外部URLから安全に取得したプレビュー",
      tags: ["messages"],
      request: { params: Account, body: jsonBody({ url: z.string().max(2048) }) },
      responses: {
        200: ok("URLプレビュー", {
          preview: typed<NonNullable<Result<typeof fetchLinkPreview>>>().nullable(),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const preview = await fetchLinkPreview(body.url, accountId);
        return success(c, { preview });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/link-preview/image/{imageId}",
      operationId: "getLinkPreviewImage",
      summary: "URLプレビュー画像取得",
      description: "Vyline拡張。期限付きキャッシュの画像データ",
      tags: ["messages"],
      request: { params: Account.extend({ imageId: param("画像キャッシュ ID") }) },
      responses: { 200: binary("画像"), 404: failure("画像なし"), ...errors },
    }),
    (c) => {
      const image = readLinkPreviewImage(c.req.param("imageId"));
      if (!image) return fail(c, 404, "preview image not found");
      c.header("Cache-Control", "private, max-age=14400, immutable");
      c.header("X-Content-Type-Options", "nosniff");
      return c.body(new Uint8Array(image.bytes), 200, { "Content-Type": image.contentType });
    },
  );
