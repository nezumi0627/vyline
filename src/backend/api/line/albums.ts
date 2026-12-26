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
import {
  Account,
  array,
  binary,
  createRoute,
  createRouter,
  errors,
  fail,
  json,
  jsonBody,
  object,
  optional,
  param,
  queryText,
  rawBody,
  required,
  typed,
  z,
  type Result,
} from "../openapi.js";

type Photo = Parameters<typeof addAlbumPhotos>[2]["photos"][number];

const Album = Account.extend({ albumId: param("アルバム ID") });
const Chat = object({ chatId: required().openapi({ description: "対象チャット ID" }) });
const ListQuery = Chat.extend({
  cursor: queryText("ページング cursor"),
  orderBy: queryText("並び順"),
  include: queryText("追加取得フィールド"),
});
const title = z.string({ error: "required" }).trim().min(1, "required");

// ─── albums（固定操作のみ公開し、任意 path proxy は持たない） ───
async function albumClient(c: Context) {
  const accountId = c.req.param("accountId");
  if (!accountId) return null;
  try {
    return await getContentClient(accountId);
  } catch {
    return null;
  }
}

export const albumsRouter = createRouter()
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/albums",
      operationId: "listAlbums",
      summary: "アルバム一覧取得",
      tags: ["albums"],
      request: { params: Account, query: ListQuery },
      responses: { 200: json("アルバム一覧", z.unknown()), ...errors },
    }),
    async (c) => {
      try {
        const client = await albumClient(c);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await listAlbums(client, c.req.valid("query")), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/albums/preview",
      operationId: "previewAlbums",
      summary: "アルバムプレビュー取得",
      tags: ["albums"],
      request: {
        params: Account,
        query: Chat.extend({
          pageSize: queryText("取得件数"),
          thumbnailCount: queryText("サムネイル数"),
          viewType: queryText("表示種別"),
        }),
      },
      responses: { 200: json("アルバムプレビュー", z.unknown()), ...errors },
    }),
    async (c) => {
      try {
        const client = await albumClient(c);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await previewAlbums(client, c.req.valid("query")), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/albums",
      operationId: "createAlbum",
      summary: "アルバム作成",
      tags: ["albums"],
      request: {
        params: Account,
        body: jsonBody({ chatId: required(), title, modifyDuplicateTitle: optional(z.boolean()) }),
      },
      responses: { 200: json("作成結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const body = c.req.valid("json");
      try {
        const client = await albumClient(c);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(
          await createAlbum(client, {
            chatId: body.chatId,
            title: body.title,
            ...(body.modifyDuplicateTitle !== undefined
              ? { modifyDuplicateTitle: body.modifyDuplicateTitle }
              : {}),
          }),
          200,
        );
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "patch",
      path: "/{accountId}/albums/{albumId}",
      operationId: "updateAlbum",
      summary: "アルバム名変更",
      tags: ["albums"],
      request: { params: Album, body: jsonBody({ chatId: required(), title }) },
      responses: { 200: json("更新結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const body = c.req.valid("json");
      try {
        const client = await albumClient(c);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(
          await updateAlbum(client, c.req.param("albumId"), {
            chatId: body.chatId,
            title: body.title,
          }),
          200,
        );
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/albums/{albumId}",
      operationId: "deleteAlbum",
      summary: "アルバム削除",
      tags: ["albums"],
      request: { params: Album, query: Chat },
      responses: { 200: json("削除結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const { chatId } = c.req.valid("query");
      try {
        const client = await albumClient(c);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await deleteAlbum(client, c.req.param("albumId"), chatId), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/albums/{albumId}/share",
      operationId: "shareAlbum",
      summary: "アルバムをチャットへ共有",
      tags: ["albums"],
      request: { params: Album, body: jsonBody({ chatId: required() }) },
      responses: { 200: json("共有結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const body = c.req.valid("json");
      try {
        const client = await albumClient(c);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(await shareAlbum(client, c.req.param("albumId"), body.chatId), 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/albums/{albumId}/media",
      operationId: "uploadAlbumMedia",
      summary: "アルバム用画像・動画アップロード",
      tags: ["albums"],
      request: { params: Album, query: Chat, body: rawBody("application/octet-stream") },
      responses: {
        200: json("OBS object ID", typed<Result<typeof uploadAlbumMedia>>()),
        ...errors,
      },
    }),
    async (c) => {
      const { chatId } = c.req.valid("query");
      if (tooLargeContentLength(c, MAX_RAW_MEDIA_BYTES)) {
        return fail(c, 413, "file too large");
      }
      try {
        const client = await albumClient(c);
        if (!client) return fail(c, 401, "not logged in");
        const contentType = c.req.header("content-type");
        const bytes = await readLimitedBytes(c, MAX_RAW_MEDIA_BYTES);
        if (!bytes) return fail(c, 413, "file too large");
        return c.json(
          await uploadAlbumMedia(client, c.req.param("albumId"), {
            chatId,
            data: bytesToBlob(bytes, contentType),
            ...(contentType ? { contentType } : {}),
          }),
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
      path: "/{accountId}/albums/{albumId}/photos",
      operationId: "addAlbumPhotos",
      summary: "アルバムへ写真・動画追加",
      tags: ["albums"],
      request: {
        params: Album,
        body: jsonBody({ chatId: required(), photos: array(typed<Photo>()) }),
      },
      responses: { 200: json("追加結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const body = c.req.valid("json");
      try {
        const client = await albumClient(c);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(
          await addAlbumPhotos(client, c.req.param("albumId"), {
            chatId: body.chatId,
            albumId: c.req.param("albumId"),
            photos: body.photos,
          }),
          200,
        );
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/albums/{albumId}/photos",
      operationId: "deleteAlbumPhotos",
      summary: "アルバム内写真・動画削除",
      tags: ["albums"],
      request: {
        params: Album,
        body: jsonBody({ chatId: required(), photoIds: array(z.string()) }),
      },
      responses: { 200: json("削除結果", z.unknown()), ...errors },
    }),
    async (c) => {
      const body = c.req.valid("json");
      try {
        const client = await albumClient(c);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(
          await deleteAlbumPhotos(client, c.req.param("albumId"), body.chatId, body.photoIds),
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
      path: "/{accountId}/albums/{albumId}/photos",
      operationId: "listAlbumPhotos",
      summary: "アルバム内写真・動画一覧",
      tags: ["albums"],
      request: {
        params: Album,
        query: ListQuery.extend({
          pageSize: queryText("取得件数"),
          filterType: queryText("メディア種別フィルタ"),
          targetUser: queryText("投稿者フィルタ"),
        }),
      },
      responses: { 200: json("写真・動画一覧", z.unknown()), ...errors },
    }),
    async (c) => {
      try {
        const client = await albumClient(c);
        if (!client) return fail(c, 401, "not logged in");
        return c.json(
          await listAlbumPhotos(client, c.req.param("albumId"), c.req.valid("query")),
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
      path: "/{accountId}/albums/{albumId}/media/{oid}",
      operationId: "downloadAlbumMedia",
      summary: "アルバム原寸メディア取得",
      tags: ["albums"],
      request: {
        params: Album.extend({ oid: param("メディア object ID") }),
        query: Chat.extend({ mediaType: queryText("image または video") }),
      },
      responses: { 200: binary("原寸メディア"), ...errors },
    }),
    async (c) => {
      try {
        const client = await albumClient(c);
        if (!client) return fail(c, 401, "not logged in");
        const query = c.req.valid("query");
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
    },
  );
