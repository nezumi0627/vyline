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
import { handleError } from "./shared.js";
import {
  Account,
  createRoute,
  createRouter,
  errors,
  fail,
  json,
  jsonBody,
  object,
  oneOf,
  optional,
  param,
  rawBody,
  required,
  typed,
  z,
  type Result,
} from "../openapi.js";

const Note = Account.extend({ postId: param("ノート ID") });
const Comment = Account.extend({ commentId: param("コメント ID") });
const Home = object({ homeId: required().openapi({ description: "対象グループ / ホーム ID" }) });
const strings = optional(z.array(z.coerce.string<string>()));
const content = {
  text: optional(z.string()),
  sharedPostId: optional(z.string()),
  stickerIds: strings,
  stickerPackageIds: strings,
  mediaObjectIds: strings,
  mediaObjectTypes: strings.openapi({ items: { type: "string", enum: ["PHOTO", "VIDEO"] } }),
  contents: optional(z.record(z.string(), z.unknown())),
};
/** ノートの内容の項目だけを選ぶ。 */
const noteContent = (body: z.output<ReturnType<typeof object<typeof content>>>) =>
  Object.fromEntries(
    Object.keys(content).flatMap((key) =>
      key in body ? [[key, body[key as keyof typeof body]]] : [],
    ),
  ) as Partial<typeof body>;

export const notesRouter = createRouter()
  // ─── notes（LINE ノート / Timeline） ───
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/notes",
      operationId: "getNotes",
      summary: "ノート一覧取得",
      tags: ["notes"],
      request: { params: Account, query: Home },
      responses: { 200: json("ノート配列", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { homeId } = c.req.valid("query");
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await listNotes(accountId, client, homeId), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/notes/updates",
      operationId: "getGroupHomeUpdates",
      summary: "ノート・アルバム更新差分取得",
      description: "iOS 実機の grouphome/isnew API。revision 以降に更新されたホームを返す。",
      tags: ["notes", "albums"],
      request: {
        params: Account,
        query: object({
          revision: z
            .string()
            .regex(/^\d+$/, "must be a non-negative integer")
            .openapi({ description: "前回取得した revision" }),
        }),
      },
      responses: { 200: json("更新差分", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const revision = Number(c.req.valid("query").revision);
      if (!Number.isSafeInteger(revision)) {
        return fail(c, 400, "revision must be a non-negative integer");
      }
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await getGroupHomeUpdates(client, revision), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/notes",
      operationId: "createNote",
      summary: "ノート投稿",
      tags: ["notes"],
      request: {
        params: Account,
        body: jsonBody({
          homeId: required().openapi({ description: "投稿先ホーム MID" }),
          ...content,
          postInfo: optional(z.record(z.string(), z.unknown())),
        }),
      },
      responses: { 200: json("作成結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      if (
        !body.text &&
        !body.sharedPostId &&
        !body.stickerIds?.length &&
        !body.mediaObjectIds?.length &&
        !body.contents
      ) {
        return fail(c, 400, "note content required");
      }
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        const { homeId, ...input } = body;
        return c.json(await createNote(accountId, client, homeId, input), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "patch",
      path: "/{accountId}/notes/{postId}",
      operationId: "updateNote",
      summary: "ノート更新",
      tags: ["notes"],
      request: { params: Note, body: jsonBody({ homeId: required(), ...content }) },
      responses: { 200: json("更新結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const postId = c.req.param("postId");
      const body = c.req.valid("json");
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await updateNote(client, body.homeId, postId, noteContent(body)), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/notes/{postId}/like",
      operationId: "likeNote",
      summary: "ノートにリアクション",
      tags: ["notes"],
      request: {
        params: Note,
        body: jsonBody({
          homeId: required(),
          likeType: oneOf(["1001", "1002", "1003", "1004", "1005", "1006"]),
        }),
      },
      responses: { 200: json("リアクション結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const postId = c.req.param("postId");
      const body = c.req.valid("json");
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await likeNote(client, body.homeId, postId, body.likeType), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/notes/{postId}/like",
      operationId: "unlikeNote",
      summary: "ノートのリアクション解除",
      tags: ["notes"],
      request: { params: Note, query: Home },
      responses: { 200: json("解除結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const postId = c.req.param("postId");
      const { homeId } = c.req.valid("query");
      try {
        const client = await getContentClient(accountId);
        return c.json(await unlikeNote(client, homeId, postId), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/notes/{postId}/like",
      operationId: "getNoteLike",
      summary: "自分のノートリアクション取得",
      tags: ["notes"],
      request: { params: Note, query: Home },
      responses: { 200: json("リアクション", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const postId = c.req.param("postId");
      const { homeId } = c.req.valid("query");
      try {
        const client = await getContentClient(accountId);
        return c.json(await getNoteLike(client, homeId, postId), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/notes/{postId}/likes",
      operationId: "listNoteLikes",
      summary: "ノートのリアクション一覧取得",
      tags: ["notes"],
      request: { params: Note, query: Home },
      responses: { 200: json("リアクション一覧", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const postId = c.req.param("postId");
      const { homeId } = c.req.valid("query");
      try {
        const client = await getContentClient(accountId);
        return c.json(await listNoteLikes(client, homeId, postId), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/notes/{postId}/comments",
      operationId: "commentNote",
      summary: "ノートへコメント",
      tags: ["notes"],
      request: {
        params: Note,
        body: jsonBody({
          homeId: required(),
          text: optional(z.string()),
          imageObjectId: optional(z.string()),
        }),
      },
      responses: { 200: json("コメント作成結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const postId = c.req.param("postId");
      const body = c.req.valid("json");
      if (!body.text && !body.imageObjectId) {
        return fail(c, 400, "comment content required");
      }
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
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
        return c.json(
          await commentNote(client, body.homeId, postId, body.text ?? "", contentsList),
          200,
        );
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/notes/{postId}/comments",
      operationId: "getNoteComments",
      summary: "ノートのコメント一覧取得",
      tags: ["notes"],
      request: { params: Note, query: Home },
      responses: { 200: json("結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const postId = c.req.param("postId");
      const { homeId } = c.req.valid("query");
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await listNoteComments(client, homeId, postId), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/notes/{postId}/comments/{commentId}",
      operationId: "deleteNoteComment",
      summary: "ノートのコメント削除",
      tags: ["notes"],
      request: { params: Note.extend({ commentId: param("コメント ID") }), query: Home },
      responses: { 200: json("結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const postId = c.req.param("postId");
      const commentId = c.req.param("commentId");
      const { homeId } = c.req.valid("query");
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await deleteNoteComment(client, homeId, postId, commentId), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/notes/comments/{commentId}/like",
      operationId: "likeNoteComment",
      summary: "コメントにリアクション",
      tags: ["notes"],
      request: {
        params: Comment,
        body: jsonBody({
          homeId: required(),
          likeType: oneOf(["1001", "1002", "1003", "1004", "1005", "1006"]),
        }),
      },
      responses: { 200: json("結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const commentId = c.req.param("commentId");
      const body = c.req.valid("json");
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await likeNoteComment(client, body.homeId, commentId, body.likeType), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/notes/comments/{commentId}/like",
      operationId: "unlikeNoteComment",
      summary: "コメントのリアクション解除",
      tags: ["notes"],
      request: { params: Comment, query: Home },
      responses: { 200: json("結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const commentId = c.req.param("commentId");
      const { homeId } = c.req.valid("query");
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await unlikeNoteComment(client, homeId, commentId), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/notes/media/{type}",
      operationId: "uploadNoteMedia",
      summary: "ノート用画像・動画アップロード",
      tags: ["notes"],
      request: {
        params: Account.extend({ type: z.enum(["image", "video"]) }),
        body: rawBody("application/octet-stream"),
      },
      responses: { 200: json("OBS object ID", typed<Result<typeof uploadNoteMedia>>()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { type } = c.req.valid("param");
      if (tooLargeContentLength(c, MAX_RAW_MEDIA_BYTES)) {
        return fail(c, 413, "file too large");
      }
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        const bytes = await readLimitedBytes(c, MAX_RAW_MEDIA_BYTES);
        if (!bytes) return fail(c, 413, "file too large");
        return c.json(
          await uploadNoteMedia(client, type, bytesToBlob(bytes, c.req.header("content-type"))),
          200,
        );
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/notes/comment-image",
      operationId: "uploadNoteCommentImage",
      summary: "ノートコメント用画像アップロード",
      tags: ["notes"],
      request: { params: Account, body: rawBody("application/octet-stream") },
      responses: {
        200: json("OBS object ID", typed<Result<typeof uploadNoteCommentImage>>()),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        const bytes = await readLimitedBytes(c, MAX_RAW_MEDIA_BYTES);
        if (!bytes) return fail(c, 413, "file too large");
        return c.json(
          await uploadNoteCommentImage(client, bytesToBlob(bytes, c.req.header("content-type"))),
          200,
        );
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/notes/{postId}",
      operationId: "getNoteDetail",
      summary: "ノート詳細取得",
      tags: ["notes"],
      request: { params: Note, query: Home },
      responses: { 200: json("ノート", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const postId = c.req.param("postId");
      const { homeId } = c.req.valid("query");
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await getNote(accountId, client, homeId, postId), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/notes/{postId}",
      operationId: "deleteNote",
      summary: "ノート削除",
      tags: ["notes"],
      request: { params: Note, query: Home },
      responses: { 200: json("結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const postId = c.req.param("postId");
      const { homeId } = c.req.valid("query");
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await deleteNote(accountId, client, homeId, postId), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/notes/{postId}/share",
      operationId: "shareNote",
      summary: "ノート共有",
      tags: ["notes"],
      request: { params: Note, body: jsonBody({ homeId: required() }) },
      responses: { 200: json("共有結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const postId = c.req.param("postId");
      const body = c.req.valid("json");
      try {
        const client = await getContentClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await shareNoteToChat(accountId, client, body.homeId, postId), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  );
