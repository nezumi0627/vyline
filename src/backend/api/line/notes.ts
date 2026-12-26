import {
  MAX_RAW_MEDIA_BYTES,
  bytesToBlob,
  readLimitedBytes,
  tooLargeContentLength,
} from "../requestLimits.js";
import {
  commentNote,
  deleteNoteComment,
  createNote,
  deleteNote,
  getNote,
  getNoteLike,
  getGroupHomeUpdates,
  likeNote,
  listNotes,
  listNoteLikes,
  listNoteComments,
  likeNoteComment,
  shareNoteToChat,
  unlikeNote,
  unlikeNoteComment,
  updateNote,
  uploadNoteCommentImage,
  uploadNoteMedia,
} from "../../service/noteService.js";
import { getContentClient } from "../../line/clientManager.js";
import { jsonBody, queryOf } from "../jsonBody.js";
import { handleError } from "./shared.js";
import { Hono } from "hono";

// 画面から送る値の型
type Home = { homeId: string };
type Note = Home & {
  text?: string;
  sharedPostId?: string;
  stickerIds?: string[];
  stickerPackageIds?: string[];
  mediaObjectIds?: string[];
  mediaObjectTypes?: string[];
  contents?: Record<string, unknown>;
  postInfo?: Record<string, unknown>;
};
type Like = Home & { likeType?: string };
type Comment = Home & { text?: string; imageObjectId?: string };

export const notesRouter = new Hono()
  // ─── notes（LINE ノート / Timeline） ───
  .get("/:accountId/notes", queryOf<Home>(), async (c) => {
    const accountId = c.req.param("accountId");
    const homeId = c.req.query("homeId");
    if (!homeId) return c.json({ ok: false, error: "homeId required" }, 400);
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(await listNotes(accountId, client, homeId));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/notes/updates", queryOf<{ revision: string }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const revisionRaw = c.req.query("revision");
    const revision = Number(revisionRaw);
    if (!revisionRaw || !Number.isSafeInteger(revision) || revision < 0) {
      return c.json({ ok: false, error: "revision must be a non-negative integer" }, 400);
    }
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(await getGroupHomeUpdates(client, revision));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/notes", jsonBody<Note>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      homeId?: string;
      text?: string;
      sharedPostId?: string;
      stickerIds?: string[];
      stickerPackageIds?: string[];
      mediaObjectIds?: string[];
      mediaObjectTypes?: string[];
      contents?: Record<string, unknown>;
      postInfo?: Record<string, unknown>;
    }>();
    if (
      !body.homeId ||
      (!body.text &&
        !body.sharedPostId &&
        !body.stickerIds?.length &&
        !body.mediaObjectIds?.length &&
        !body.contents)
    ) {
      return c.json({ ok: false, error: "homeId and note content required" }, 400);
    }
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const { homeId, ...input } = body;
      return c.json(await createNote(accountId, client, homeId, input));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .patch("/:accountId/notes/:postId", jsonBody<Note>(), async (c) => {
    const accountId = c.req.param("accountId");
    const postId = c.req.param("postId");
    const body = await c.req.json<Record<string, unknown> & { homeId?: string }>();
    if (!body.homeId) return c.json({ ok: false, error: "homeId required" }, 400);
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const { homeId, ...raw } = body;
      const input = {
        ...(typeof raw.text === "string" ? { text: raw.text } : {}),
        ...(typeof raw.sharedPostId === "string" ? { sharedPostId: raw.sharedPostId } : {}),
        ...(Array.isArray(raw.stickerIds) ? { stickerIds: raw.stickerIds.map(String) } : {}),
        ...(Array.isArray(raw.stickerPackageIds)
          ? { stickerPackageIds: raw.stickerPackageIds.map(String) }
          : {}),
        ...(Array.isArray(raw.mediaObjectIds)
          ? { mediaObjectIds: raw.mediaObjectIds.map(String) }
          : {}),
        ...(Array.isArray(raw.mediaObjectTypes)
          ? { mediaObjectTypes: raw.mediaObjectTypes.map(String) }
          : {}),
        ...(raw.contents && typeof raw.contents === "object"
          ? { contents: raw.contents as Record<string, unknown> }
          : {}),
      };
      return c.json(await updateNote(client, homeId, postId, input));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/notes/:postId/like", jsonBody<Like>(), async (c) => {
    const accountId = c.req.param("accountId");
    const postId = c.req.param("postId");
    const body = await c.req.json<{ homeId?: string; likeType?: string }>();
    if (!body.homeId) return c.json({ ok: false, error: "homeId required" }, 400);
    const allowed = new Set(["1001", "1002", "1003", "1004", "1005", "1006"]);
    if (body.likeType && !allowed.has(body.likeType)) {
      return c.json({ ok: false, error: "invalid likeType" }, 400);
    }
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(
        await likeNote(
          client,
          body.homeId,
          postId,
          body.likeType as "1001" | "1002" | "1003" | "1004" | "1005" | "1006" | undefined,
        ),
      );
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/:accountId/notes/:postId/like", queryOf<Home>(), async (c) => {
    const accountId = c.req.param("accountId");
    const postId = c.req.param("postId");
    const homeId = c.req.query("homeId");
    if (!homeId) return c.json({ ok: false, error: "homeId required" }, 400);
    try {
      const client = await getContentClient(accountId);
      return c.json(await unlikeNote(client, homeId, postId));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/notes/:postId/like", queryOf<Home>(), async (c) => {
    const accountId = c.req.param("accountId");
    const postId = c.req.param("postId");
    const homeId = c.req.query("homeId");
    if (!homeId) return c.json({ ok: false, error: "homeId required" }, 400);
    try {
      const client = await getContentClient(accountId);
      return c.json(await getNoteLike(client, homeId, postId));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/notes/:postId/likes", queryOf<Home>(), async (c) => {
    const accountId = c.req.param("accountId");
    const postId = c.req.param("postId");
    const homeId = c.req.query("homeId");
    if (!homeId) return c.json({ ok: false, error: "homeId required" }, 400);
    try {
      const client = await getContentClient(accountId);
      return c.json(await listNoteLikes(client, homeId, postId));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/notes/:postId/comments", jsonBody<Comment>(), async (c) => {
    const accountId = c.req.param("accountId");
    const postId = c.req.param("postId");
    const body = await c.req.json<{ homeId?: string; text?: string; imageObjectId?: string }>();
    if (!body.homeId || (!body.text && !body.imageObjectId)) {
      return c.json({ ok: false, error: "homeId and comment content required" }, 400);
    }
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const contentsList = body.imageObjectId
        ? [
            {
              categoryId: "media",
              extData: {
                objectId: body.imageObjectId,
                type: "PHOTO",
                obsNamespace: "cmt",
                serviceName: "myhome",
              },
            },
          ]
        : undefined;
      return c.json(await commentNote(client, body.homeId, postId, body.text ?? "", contentsList));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/notes/:postId/comments", queryOf<Home>(), async (c) => {
    const accountId = c.req.param("accountId");
    const postId = c.req.param("postId");
    const homeId = c.req.query("homeId");
    if (!homeId) return c.json({ ok: false, error: "homeId required" }, 400);
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(await listNoteComments(client, homeId, postId));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/:accountId/notes/:postId/comments/:commentId", queryOf<Home>(), async (c) => {
    const accountId = c.req.param("accountId");
    const postId = c.req.param("postId");
    const commentId = c.req.param("commentId");
    const homeId = c.req.query("homeId");
    if (!homeId) return c.json({ ok: false, error: "homeId required" }, 400);
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(await deleteNoteComment(client, homeId, postId, commentId));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/notes/comments/:commentId/like", jsonBody<Like>(), async (c) => {
    const accountId = c.req.param("accountId");
    const commentId = c.req.param("commentId");
    const body = await c.req.json<{ homeId?: string; likeType?: string }>();
    if (!body.homeId) return c.json({ ok: false, error: "homeId required" }, 400);
    const allowed = new Set(["1001", "1002", "1003", "1004", "1005", "1006"]);
    if (body.likeType && !allowed.has(body.likeType)) {
      return c.json({ ok: false, error: "invalid likeType" }, 400);
    }
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(
        await likeNoteComment(
          client,
          body.homeId,
          commentId,
          body.likeType as "1001" | "1002" | "1003" | "1004" | "1005" | "1006" | undefined,
        ),
      );
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/:accountId/notes/comments/:commentId/like", queryOf<Home>(), async (c) => {
    const accountId = c.req.param("accountId");
    const commentId = c.req.param("commentId");
    const homeId = c.req.query("homeId");
    if (!homeId) return c.json({ ok: false, error: "homeId required" }, 400);
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(await unlikeNoteComment(client, homeId, commentId));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/notes/media/:type", async (c) => {
    const accountId = c.req.param("accountId");
    const type = c.req.param("type");
    if (type !== "image" && type !== "video") {
      return c.json({ ok: false, error: "type must be image or video" }, 400);
    }
    if (tooLargeContentLength(c, MAX_RAW_MEDIA_BYTES)) {
      return c.json({ ok: false, error: "file too large" }, 413);
    }
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const bytes = await readLimitedBytes(c, MAX_RAW_MEDIA_BYTES);
      if (!bytes) return c.json({ ok: false, error: "file too large" }, 413);
      return c.json(
        await uploadNoteMedia(client, type, bytesToBlob(bytes, c.req.header("content-type"))),
      );
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/notes/comment-image", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const bytes = await readLimitedBytes(c, MAX_RAW_MEDIA_BYTES);
      if (!bytes) return c.json({ ok: false, error: "file too large" }, 413);
      return c.json(
        await uploadNoteCommentImage(client, bytesToBlob(bytes, c.req.header("content-type"))),
      );
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/notes/:postId", queryOf<Home>(), async (c) => {
    const accountId = c.req.param("accountId");
    const postId = c.req.param("postId");
    const homeId = c.req.query("homeId");
    if (!homeId) return c.json({ ok: false, error: "homeId required" }, 400);
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(await getNote(accountId, client, homeId, postId));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/:accountId/notes/:postId", queryOf<Home>(), async (c) => {
    const accountId = c.req.param("accountId");
    const postId = c.req.param("postId");
    const homeId = c.req.query("homeId");
    if (!homeId) return c.json({ ok: false, error: "homeId required" }, 400);
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(await deleteNote(accountId, client, homeId, postId));
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/notes/:postId/share", jsonBody<Home>(), async (c) => {
    const accountId = c.req.param("accountId");
    const postId = c.req.param("postId");
    const body = await c.req.json<{ homeId?: string }>();
    if (!body.homeId) {
      return c.json({ ok: false, error: "homeId required" }, 400);
    }
    try {
      const client = await getContentClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      return c.json(await shareNoteToChat(accountId, client, body.homeId, postId));
    } catch (err) {
      return handleError(err, c);
    }
  });
