import type { Context } from "hono";
import {
  MAX_RAW_MEDIA_BYTES,
  bytesToBlob,
  readLimitedBytes,
  tooLargeContentLength,
} from "../requestLimits.js";
import {
  addAlbumPhotos,
  createAlbum,
  deleteAlbum,
  deleteAlbumPhotos,
  downloadAlbumMedia,
  listAlbumPhotos,
  listAlbums,
  previewAlbums,
  shareAlbum,
  updateAlbum,
  uploadAlbumMedia,
} from "../../service/albumService.js";
import { getContentClient } from "../../line/clientManager.js";
import { handleError } from "./shared.js";
import { Hono } from "hono";

// ─── albums（固定操作のみ公開し、任意 path proxy は持たない） ───
function albumQuery(c: Context): Record<string, string> {
  return Object.fromEntries(new URL(c.req.url).searchParams.entries());
}

async function albumClient(c: Context) {
  const accountId = c.req.param("accountId");
  if (!accountId) return null;
  try {
    return await getContentClient(accountId);
  } catch {
    return null;
  }
}

export const albumsRouter = new Hono()
  .get("/:accountId/albums", async (c) => {
    try {
      const client = await albumClient(c);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const query = albumQuery(c);
      if (!query.chatId) return c.json({ ok: false, error: "chatId required" }, 400);
      return c.json(
        await listAlbums(
          client,
          query as { chatId: string; cursor?: string; orderBy?: string; include?: string },
        ),
      );
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/albums/preview", async (c) => {
    try {
      const client = await albumClient(c);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const query = albumQuery(c);
      if (!query.chatId) return c.json({ ok: false, error: "chatId required" }, 400);
      return c.json(
        await previewAlbums(
          client,
          query as {
            chatId: string;
            pageSize?: string;
            thumbnailCount?: string;
            viewType?: string;
          },
        ),
      );
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/albums", async (c) => {
    const body = await c.req.json<{
      chatId?: string;
      title?: string;
      modifyDuplicateTitle?: boolean;
    }>();
    if (!body.chatId || !body.title?.trim())
      return c.json({ ok: false, error: "chatId and title required" }, 400);
    try {
      const client = await albumClient(c);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(
        await createAlbum(client, {
          chatId: body.chatId,
          title: body.title.trim(),
          ...(body.modifyDuplicateTitle !== undefined
            ? { modifyDuplicateTitle: body.modifyDuplicateTitle }
            : {}),
        }),
      );
    } catch (err) {
      return handleError(err, c);
    }
  })
  .patch("/:accountId/albums/:albumId", async (c) => {
    const body = await c.req.json<{ chatId?: string; title?: string }>();
    if (!body.chatId || !body.title?.trim())
      return c.json({ ok: false, error: "chatId and title required" }, 400);
    try {
      const client = await albumClient(c);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(
        await updateAlbum(client, c.req.param("albumId"), {
          chatId: body.chatId,
          title: body.title.trim(),
        }),
      );
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/:accountId/albums/:albumId", async (c) => {
    const chatId = c.req.query("chatId");
    if (!chatId) return c.json({ ok: false, error: "chatId required" }, 400);
    try {
      const client = await albumClient(c);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(await deleteAlbum(client, c.req.param("albumId"), chatId));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/albums/:albumId/share", async (c) => {
    const body = await c.req.json<{ chatId?: string }>();
    if (!body.chatId) return c.json({ ok: false, error: "chatId required" }, 400);
    try {
      const client = await albumClient(c);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(await shareAlbum(client, c.req.param("albumId"), body.chatId));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/albums/:albumId/media", async (c) => {
    const chatId = c.req.query("chatId");
    if (!chatId) return c.json({ ok: false, error: "chatId required" }, 400);
    if (tooLargeContentLength(c, MAX_RAW_MEDIA_BYTES)) {
      return c.json({ ok: false, error: "file too large" }, 413);
    }
    try {
      const client = await albumClient(c);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const contentType = c.req.header("content-type");
      const bytes = await readLimitedBytes(c, MAX_RAW_MEDIA_BYTES);
      if (!bytes) return c.json({ ok: false, error: "file too large" }, 413);
      return c.json(
        await uploadAlbumMedia(client, c.req.param("albumId"), {
          chatId,
          data: bytesToBlob(bytes, contentType),
          ...(contentType ? { contentType } : {}),
        }),
      );
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/albums/:albumId/photos", async (c) => {
    const body = await c.req.json<{
      chatId?: string;
      photos?: Parameters<typeof addAlbumPhotos>[2]["photos"];
    }>();
    if (!body.chatId || !body.photos?.length)
      return c.json({ ok: false, error: "chatId and photos required" }, 400);
    try {
      const client = await albumClient(c);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(
        await addAlbumPhotos(client, c.req.param("albumId"), {
          chatId: body.chatId,
          albumId: c.req.param("albumId"),
          photos: body.photos,
        }),
      );
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/:accountId/albums/:albumId/photos", async (c) => {
    const body = await c.req.json<{ chatId?: string; photoIds?: string[] }>();
    if (!body.chatId || !body.photoIds?.length)
      return c.json({ ok: false, error: "chatId and photoIds required" }, 400);
    try {
      const client = await albumClient(c);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(
        await deleteAlbumPhotos(client, c.req.param("albumId"), body.chatId, body.photoIds),
      );
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/albums/:albumId/photos", async (c) => {
    try {
      const client = await albumClient(c);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const query = albumQuery(c);
      if (!query.chatId) return c.json({ ok: false, error: "chatId required" }, 400);
      return c.json(
        await listAlbumPhotos(client, c.req.param("albumId"), {
          chatId: query.chatId,
          ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
          ...(query.pageSize !== undefined ? { pageSize: query.pageSize } : {}),
          ...(query.orderBy !== undefined ? { orderBy: query.orderBy } : {}),
          ...(query.include !== undefined ? { include: query.include } : {}),
          ...(query.filterType !== undefined ? { filterType: query.filterType } : {}),
          ...(query.targetUser !== undefined ? { targetUser: query.targetUser } : {}),
        }),
      );
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/albums/:albumId/media/:oid", async (c) => {
    try {
      const client = await albumClient(c);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const query = albumQuery(c);
      if (!query.chatId) return c.json({ ok: false, error: "chatId required" }, 400);
      const mediaType = query.mediaType === "video" ? "video" : "image";
      const response = await downloadAlbumMedia(client, c.req.param("albumId"), {
        chatId: query.chatId,
        oid: c.req.param("oid"),
        mediaType,
      });
      return new Response(response.body, {
        status: 200,
        headers: {
          "content-type":
            response.headers.get("content-type") ??
            (mediaType === "video" ? "video/mp4" : "image/jpeg"),
          "cache-control": "private, max-age=300",
        },
      });
    } catch (err) {
      return handleError(err, c);
    }
  });
