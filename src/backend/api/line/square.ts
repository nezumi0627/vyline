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
import { jsonBody, queryOf } from "../jsonBody.js";
import { handleError } from "./shared.js";
import { Hono } from "hono";

// 画面から送る値の型
type SquareText = { operationId: string; text: string };
type SquareSticker = {
  operationId: string;
  packageId: string;
  stickerId: string;
  isPremium: boolean;
};
type SquareReaction = {
  reaction: "NICE" | "LOVE" | "FUN" | "AMAZING" | "SAD" | "OMG";
  threadMid?: string;
};
type MessagesQuery = { limit: string; threadMid?: string };
type MembersQuery = { limit: string; cursor?: string };
type NewSquare = { name: string; description: string };
type MessageRef = { messageId: string };

export const squareRouter = new Hono()
  // OpenChat / Square is an explicitly opted-in, separate transport and database.
  // The status/enable endpoints are local-only; no Square RPC occurs until a caller
  // uses overview/messages/send after enabling the feature.
  .get("/:accountId/square/status", (c) => c.json(getSquareFeatureStatus(c.req.param("accountId"))))
  .post("/:accountId/square/enable", jsonBody<{ enabled: true }>(), async (c) => {
    const body = await c.req.json<{ enabled?: unknown }>().catch((): { enabled?: unknown } => ({}));
    if (body.enabled !== true) return c.json({ ok: false, error: "enabled must be true" }, 400);
    return c.json(await setSquareFeatureEnabled(c.req.param("accountId"), true));
  })
  .post("/:accountId/square/disable", (c) =>
    c.json(setSquareFeatureEnabled(c.req.param("accountId"), false)),
  )
  .get("/:accountId/square/overview", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const store = getSquareFeatureStore(accountId);
      const generation = store.getGeneration();
      try {
        return c.json(await loadSquareOverview(accountId, client));
      } catch (error) {
        const cached = readSquareCacheForGeneration(store, generation);
        if (cached.rooms && (cached.rooms.length > 0 || cached.squares.length > 0)) {
          return c.json({
            ...cached,
            stale: true,
            warning: "Square refresh failed; showing cached data",
          });
        }
        throw error;
      }
    } catch (error) {
      return handleError(error, c);
    }
  })
  .post("/:accountId/square/create", jsonBody<NewSquare>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req
      .json<{ name?: unknown; description?: unknown }>()
      .catch((): { name?: unknown; description?: unknown } => ({}));
    if (
      typeof body.name !== "string" ||
      !body.name.trim() ||
      body.name.trim().length > 100 ||
      (body.description !== undefined &&
        (typeof body.description !== "string" || body.description.length > 1000))
    ) {
      return c.json({ ok: false, error: "invalid Square name or description" }, 400);
    }
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(
        await createPrivateSquare(accountId, body.name, body.description ?? "", client),
      );
    } catch (error) {
      return handleError(error, c);
    }
  })
  .get("/:accountId/square/rooms/:roomId/announcements", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      try {
        return c.json(await listSquareAnnouncements(accountId, c.req.param("roomId"), client));
      } catch (error) {
        const cached = readSquareAnnouncementsCache(accountId, c.req.param("roomId"));
        if (cached.announcements.length > 0) return c.json(cached);
        throw error;
      }
    } catch (error) {
      return handleError(error, c);
    }
  })
  .get("/:accountId/square/rooms/:roomId/invitation", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(await getSquareInvitationUrl(accountId, c.req.param("roomId"), client));
    } catch (error) {
      return handleError(error, c);
    }
  })
  .post("/:accountId/square/rooms/:roomId/announcements", jsonBody<MessageRef>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req
      .json<{ messageId?: unknown }>()
      .catch((): { messageId?: unknown } => ({}));
    if (typeof body.messageId !== "string" || !body.messageId || body.messageId.length > 512)
      return c.json({ ok: false, error: "messageId is required" }, 400);
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(
        await createSquareAnnouncement(accountId, c.req.param("roomId"), body.messageId, client),
      );
    } catch (error) {
      return handleError(error, c);
    }
  })
  .delete("/:accountId/square/rooms/:roomId/announcements/:announcementSeq", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(
        await deleteSquareAnnouncement(
          accountId,
          c.req.param("roomId"),
          c.req.param("announcementSeq"),
          client,
        ),
      );
    } catch (error) {
      return handleError(error, c);
    }
  })
  .get("/:accountId/square/search", queryOf<{ q: string }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const query = c.req.query("q") ?? "";
    if (query.trim().length < 2 || query.length > 100) {
      return c.json({ ok: false, error: "q must contain 2 to 100 characters" }, 400);
    }
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const result = await searchSquareCatalog(accountId, query, client);
      return result.ok ? c.json(result) : c.json(result, 429);
    } catch (error) {
      return handleError(error, c);
    }
  })
  .get("/:accountId/square/rooms/:roomId/messages", queryOf<MessagesQuery>(), async (c) => {
    const accountId = c.req.param("accountId");
    const limit = Number(c.req.query("limit") ?? 50);
    const threadMid = c.req.query("threadMid") || undefined;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      return c.json({ ok: false, error: "limit must be between 1 and 100" }, 400);
    }
    if (threadMid && threadMid.length > 512) {
      return c.json({ ok: false, error: "threadMid is too long" }, 400);
    }
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const store = getSquareFeatureStore(accountId);
      const generation = store.getGeneration();
      try {
        return c.json(
          await listSquareMessages(accountId, c.req.param("roomId"), client, limit, threadMid),
        );
      } catch (error) {
        const cached = readSquareCacheForGeneration(
          store,
          generation,
          c.req.param("roomId"),
          threadMid,
        );
        if (cached.messages && cached.messages.length > 0)
          return c.json({ ...cached, roomId: c.req.param("roomId"), stale: true });
        throw error;
      }
    } catch (error) {
      return handleError(error, c);
    }
  })
  .post("/:accountId/square/rooms/:roomId/messages", jsonBody<SquareText>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req
      .json<{ text?: unknown; operationId?: unknown }>()
      .catch((): { text?: unknown; operationId?: unknown } => ({}));
    if (
      typeof body.text !== "string" ||
      !body.text.trim() ||
      body.text.length > 5000 ||
      typeof body.operationId !== "string"
    ) {
      return c.json({ ok: false, error: "text and operationId are required" }, 400);
    }
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const result = await sendSquareText(
        accountId,
        c.req.param("roomId"),
        body.operationId,
        body.text,
        client,
      );
      if (result.ok) return c.json(result);
      return result.error === "SQUARE_SEND_RATE_LIMIT" ? c.json(result, 429) : c.json(result, 409);
    } catch (error) {
      return handleError(error, c);
    }
  })
  .post("/:accountId/square/rooms/:roomId/stickers", jsonBody<SquareSticker>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req
      .json<{
        operationId?: unknown;
        packageId?: unknown;
        stickerId?: unknown;
        isPremium?: unknown;
      }>()
      .catch(
        (): {
          operationId?: unknown;
          packageId?: unknown;
          stickerId?: unknown;
          isPremium?: unknown;
        } => ({}),
      );
    if (
      typeof body.operationId !== "string" ||
      typeof body.packageId !== "string" ||
      typeof body.stickerId !== "string" ||
      (body.isPremium !== undefined && typeof body.isPremium !== "boolean")
    ) {
      return c.json({ ok: false, error: "operationId, packageId and stickerId are required" }, 400);
    }
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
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
      return c.json(result);
    } catch (error) {
      return handleError(error, c);
    }
  })
  .post(
    "/:accountId/square/rooms/:roomId/messages/:messageId/read",
    jsonBody<{ threadMid?: string }>(),
    async (c) => {
      const accountId = c.req.param("accountId");
      const roomId = c.req.param("roomId");
      const messageId = c.req.param("messageId");
      const body = await c.req
        .json<{ threadMid?: unknown }>()
        .catch((): { threadMid?: unknown } => ({}));
      if (
        body.threadMid !== undefined &&
        (typeof body.threadMid !== "string" || body.threadMid.length > 512)
      )
        return c.json({ ok: false, error: "invalid threadMid" }, 400);
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
        return c.json(
          await markSquareMessageAsRead(
            accountId,
            roomId,
            messageId,
            client,
            body.threadMid as string | undefined,
          ),
        );
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .post(
    "/:accountId/square/rooms/:roomId/messages/:messageId/reactions",
    jsonBody<SquareReaction>(),
    async (c) => {
      const accountId = c.req.param("accountId");
      const roomId = c.req.param("roomId");
      const messageId = c.req.param("messageId");
      const body = await c.req
        .json<{ reaction?: unknown; threadMid?: unknown }>()
        .catch((): { reaction?: unknown; threadMid?: unknown } => ({}));
      const reactions = ["NICE", "LOVE", "FUN", "AMAZING", "SAD", "OMG"] as const;
      if (
        typeof body.reaction !== "string" ||
        !reactions.includes(body.reaction as (typeof reactions)[number]) ||
        (body.threadMid !== undefined &&
          (typeof body.threadMid !== "string" || body.threadMid.length > 512))
      ) {
        return c.json({ ok: false, error: "invalid reaction or threadMid" }, 400);
      }
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
        return c.json(
          await reactToSquareMessage(
            accountId,
            roomId,
            messageId,
            body.reaction as (typeof reactions)[number],
            client,
            body.threadMid as string | undefined,
          ),
        );
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .post(
    "/:accountId/square/rooms/:roomId/threads/:threadMid/messages",
    jsonBody<SquareText>(),
    async (c) => {
      const accountId = c.req.param("accountId");
      const roomId = c.req.param("roomId");
      const threadMid = c.req.param("threadMid");
      const body = await c.req
        .json<{ text?: unknown; operationId?: unknown }>()
        .catch((): { text?: unknown; operationId?: unknown } => ({}));
      if (
        typeof body.text !== "string" ||
        !body.text.trim() ||
        body.text.length > 5000 ||
        typeof body.operationId !== "string"
      ) {
        return c.json({ ok: false, error: "text and operationId are required" }, 400);
      }
      try {
        if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
        const client = getClient(accountId);
        if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
        const result = await sendSquareThreadText(
          accountId,
          roomId,
          threadMid,
          body.operationId,
          body.text,
          client,
        );
        if (result.ok) return c.json(result);
        return result.error === "SQUARE_SEND_RATE_LIMIT"
          ? c.json(result, 429)
          : c.json(result, 409);
      } catch (error) {
        return handleError(error, c);
      }
    },
  )
  .get("/:accountId/square/rooms/:roomId/threads/:threadMid", async (c) => {
    const accountId = c.req.param("accountId");
    const roomId = c.req.param("roomId");
    const threadMid = c.req.param("threadMid");
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(await loadSquareThreadContext(accountId, roomId, threadMid, client));
    } catch (error) {
      return handleError(error, c);
    }
  })
  .get("/:accountId/square/rooms/:roomId/members", queryOf<MembersQuery>(), async (c) => {
    const accountId = c.req.param("accountId");
    const limit = Number(c.req.query("limit") ?? 100);
    const continuationToken = c.req.query("cursor") || undefined;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      return c.json({ ok: false, error: "limit must be between 1 and 100" }, 400);
    }
    if (continuationToken && continuationToken.length > 4096) {
      return c.json({ ok: false, error: "cursor is too long" }, 400);
    }
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(
        await listSquareMembers(accountId, c.req.param("roomId"), client, continuationToken, limit),
      );
    } catch (error) {
      return handleError(error, c);
    }
  })
  .get("/:accountId/square/rooms/:roomId/messages/:messageId/media-preview", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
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
  })
  .post("/:accountId/square/rooms/:roomId/threads/:threadMid/join", async (c) => {
    const accountId = c.req.param("accountId");
    const roomId = c.req.param("roomId");
    const threadMid = c.req.param("threadMid");
    try {
      if (!getSquareFeatureStatus(accountId).enabled) throw new SquareDisabledError();
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(await joinSquareThreadForAccount(accountId, roomId, threadMid, client));
    } catch (error) {
      return handleError(error, c);
    }
  })
  .post("/:accountId/link-preview", jsonBody<{ url: string }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{ url?: unknown }>().catch((): { url?: unknown } => ({}));
    if (typeof body.url !== "string" || body.url.length > 2048) {
      return c.json({ ok: false, error: "invalid URL" }, 400);
    }
    try {
      const preview = await fetchLinkPreview(body.url, accountId);
      return c.json({ ok: true, preview });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/link-preview/image/:imageId", (c) => {
    const image = readLinkPreviewImage(c.req.param("imageId"));
    if (!image) return c.json({ ok: false, error: "preview image not found" }, 404);
    c.header("Cache-Control", "private, max-age=14400, immutable");
    c.header("X-Content-Type-Options", "nosniff");
    return c.body(new Uint8Array(image.bytes), 200, { "Content-Type": image.contentType });
  });
