/** openapi/albums.ts — albums ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, pathParam, queryParam, jsonRes, body } from "./helpers.js";

export const albumsRoutes: Array<[string, Method, OpSpec]> = [
  // ── albums ──────────────────────────────────────────────
  [
    "/api/line/{accountId}/albums",
    "get",
    {
      op: "listAlbums",
      summary: "アルバム一覧取得",
      tags: ["albums"],
      params: [
        acc,
        queryParam("chatId", "対象チャット ID", true),
        queryParam("cursor", "ページング cursor"),
        queryParam("orderBy", "並び順"),
        queryParam("include", "追加取得フィールド"),
      ],
      responses: { "200": jsonRes("アルバム一覧") },
    },
  ],
  [
    "/api/line/{accountId}/albums/preview",
    "get",
    {
      op: "previewAlbums",
      summary: "アルバムプレビュー取得",
      tags: ["albums"],
      params: [
        acc,
        queryParam("chatId", "対象チャット ID", true),
        queryParam("pageSize", "取得件数"),
        queryParam("thumbnailCount", "サムネイル数"),
        queryParam("viewType", "表示種別"),
      ],
      responses: { "200": jsonRes("アルバムプレビュー") },
    },
  ],
  [
    "/api/line/{accountId}/albums",
    "post",
    {
      op: "createAlbum",
      summary: "アルバム作成",
      tags: ["albums"],
      params: [acc],
      requestBody: body(["chatId", "title"], {
        chatId: { type: "string" },
        title: { type: "string" },
        modifyDuplicateTitle: { type: "boolean" },
      }),
      responses: { "200": jsonRes("作成結果") },
    },
  ],
  [
    "/api/line/{accountId}/albums/{albumId}",
    "patch",
    {
      op: "updateAlbum",
      summary: "アルバム名変更",
      tags: ["albums"],
      params: [acc, pathParam("albumId", "アルバム ID")],
      requestBody: body(["chatId", "title"], {
        chatId: { type: "string" },
        title: { type: "string" },
      }),
      responses: { "200": jsonRes("更新結果") },
    },
  ],
  [
    "/api/line/{accountId}/albums/{albumId}",
    "delete",
    {
      op: "deleteAlbum",
      summary: "アルバム削除",
      tags: ["albums"],
      params: [
        acc,
        pathParam("albumId", "アルバム ID"),
        queryParam("chatId", "対象チャット ID", true),
      ],
      responses: { "200": jsonRes("削除結果") },
    },
  ],
  [
    "/api/line/{accountId}/albums/{albumId}/share",
    "post",
    {
      op: "shareAlbum",
      summary: "アルバムをチャットへ共有",
      tags: ["albums"],
      params: [acc, pathParam("albumId", "アルバム ID")],
      requestBody: body(["chatId"], { chatId: { type: "string" } }),
      responses: { "200": jsonRes("共有結果") },
    },
  ],
  [
    "/api/line/{accountId}/albums/{albumId}/media",
    "post",
    {
      op: "uploadAlbumMedia",
      summary: "アルバム用画像・動画アップロード",
      tags: ["albums"],
      params: [
        acc,
        pathParam("albumId", "アルバム ID"),
        queryParam("chatId", "対象チャット ID", true),
      ],
      requestBody: {
        required: true,
        content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
      },
      responses: { "200": jsonRes("OBS object ID") },
    },
  ],
  [
    "/api/line/{accountId}/albums/{albumId}/photos",
    "post",
    {
      op: "addAlbumPhotos",
      summary: "アルバムへ写真・動画追加",
      tags: ["albums"],
      params: [acc, pathParam("albumId", "アルバム ID")],
      requestBody: body(["chatId", "photos"], {
        chatId: { type: "string" },
        photos: { type: "array", items: { type: "object" } },
      }),
      responses: { "200": jsonRes("追加結果") },
    },
  ],
  [
    "/api/line/{accountId}/albums/{albumId}/photos",
    "delete",
    {
      op: "deleteAlbumPhotos",
      summary: "アルバム内写真・動画削除",
      tags: ["albums"],
      params: [acc, pathParam("albumId", "アルバム ID")],
      requestBody: body(["chatId", "photoIds"], {
        chatId: { type: "string" },
        photoIds: { type: "array", items: { type: "string" } },
      }),
      responses: { "200": jsonRes("削除結果") },
    },
  ],
  [
    "/api/line/{accountId}/albums/{albumId}/photos",
    "get",
    {
      op: "listAlbumPhotos",
      summary: "アルバム内写真・動画一覧",
      tags: ["albums"],
      params: [
        acc,
        pathParam("albumId", "アルバム ID"),
        queryParam("chatId", "対象チャット ID", true),
        queryParam("cursor", "ページング cursor"),
        queryParam("pageSize", "取得件数"),
        queryParam("orderBy", "並び順"),
        queryParam("include", "追加取得フィールド"),
        queryParam("filterType", "メディア種別フィルタ"),
        queryParam("targetUser", "投稿者フィルタ"),
      ],
      responses: { "200": jsonRes("写真・動画一覧") },
    },
  ],
  [
    "/api/line/{accountId}/albums/{albumId}/media/{oid}",
    "get",
    {
      op: "downloadAlbumMedia",
      summary: "アルバム原寸メディア取得",
      tags: ["albums"],
      params: [
        acc,
        pathParam("albumId", "アルバム ID"),
        pathParam("oid", "メディア object ID"),
        queryParam("chatId", "対象チャット ID", true),
        queryParam("mediaType", "image または video"),
      ],
      responses: { "200": { description: "原寸メディア" } },
    },
  ],
  [
    "/api/line/{accountId}/notes/{postId}/share",
    "post",
    {
      op: "shareNote",
      summary: "ノート共有",
      tags: ["notes"],
      params: [acc, pathParam("postId", "ノート ID")],
      requestBody: body(["homeId"], { homeId: { type: "string" } }),
      responses: { "200": jsonRes("共有結果") },
    },
  ],
];
