/** openapi/notes.ts — notes ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, pathParam, queryParam, jsonRes, okRes, body } from "./helpers.js";

export const notesRoutes: Array<[string, Method, OpSpec]> = [
  // ── notes ───────────────────────────────────────────────
  [
    "/api/line/{accountId}/notes",
    "get",
    {
      op: "getNotes",
      summary: "ノート一覧取得",
      tags: ["notes"],
      params: [acc, queryParam("homeId", "対象グループ / ホーム ID", true)],
      responses: { "200": jsonRes("ノート配列") },
    },
  ],
  [
    "/api/line/{accountId}/notes/updates",
    "post",
    {
      op: "getGroupHomeUpdates",
      summary: "ノート・アルバム更新差分取得",
      description: "iOS 実機の grouphome/isnew API。revision 以降に更新されたホームを返す。",
      tags: ["notes", "albums"],
      params: [acc, queryParam("revision", "前回取得した revision", true)],
      responses: { "200": jsonRes("更新差分") },
    },
  ],
  [
    "/api/line/{accountId}/notes",
    "post",
    {
      op: "createNote",
      summary: "ノート投稿",
      tags: ["notes"],
      params: [acc],
      requestBody: body(["homeId"], {
        homeId: { type: "string", description: "投稿先ホーム MID" },
        text: { type: "string" },
        sharedPostId: { type: "string" },
        stickerIds: { type: "array", items: { type: "string" } },
        stickerPackageIds: { type: "array", items: { type: "string" } },
        mediaObjectIds: { type: "array", items: { type: "string" } },
        mediaObjectTypes: { type: "array", items: { type: "string", enum: ["PHOTO", "VIDEO"] } },
        contents: { type: "object" },
        postInfo: { type: "object" },
      }),
      responses: { "200": jsonRes("作成結果") },
    },
  ],
  [
    "/api/line/{accountId}/notes/{postId}",
    "get",
    {
      op: "getNoteDetail",
      summary: "ノート詳細取得",
      tags: ["notes"],
      params: [acc, pathParam("postId", "ノート ID"), queryParam("homeId", "対象ホーム ID", true)],
      responses: { "200": jsonRes("ノート") },
    },
  ],
  [
    "/api/line/{accountId}/notes/{postId}",
    "patch",
    {
      op: "updateNote",
      summary: "ノート更新",
      tags: ["notes"],
      params: [acc, pathParam("postId", "ノート ID"), queryParam("homeId", "対象ホーム ID", true)],
      requestBody: body(["homeId"], {
        homeId: { type: "string" },
        text: { type: "string" },
        sharedPostId: { type: "string" },
        stickerIds: { type: "array", items: { type: "string" } },
        stickerPackageIds: { type: "array", items: { type: "string" } },
        mediaObjectIds: { type: "array", items: { type: "string" } },
        mediaObjectTypes: { type: "array", items: { type: "string", enum: ["PHOTO", "VIDEO"] } },
      }),
      responses: { "200": jsonRes("更新結果") },
    },
  ],
  [
    "/api/line/{accountId}/notes/{postId}",
    "delete",
    {
      op: "deleteNote",
      summary: "ノート削除",
      tags: ["notes"],
      params: [acc, pathParam("postId", "ノート ID")],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/notes/{postId}/like",
    "post",
    {
      op: "likeNote",
      summary: "ノートにリアクション",
      tags: ["notes"],
      params: [acc, pathParam("postId", "ノート ID")],
      requestBody: body(["homeId"], {
        homeId: { type: "string" },
        likeType: { type: "string", enum: ["1001", "1002", "1003", "1004", "1005", "1006"] },
      }),
      responses: { "200": jsonRes("リアクション結果") },
    },
  ],
  [
    "/api/line/{accountId}/notes/{postId}/like",
    "delete",
    {
      op: "unlikeNote",
      summary: "ノートのリアクション解除",
      tags: ["notes"],
      params: [acc, pathParam("postId", "ノート ID"), queryParam("homeId", "対象ホーム ID", true)],
      responses: { "200": jsonRes("解除結果") },
    },
  ],
  [
    "/api/line/{accountId}/notes/{postId}/like",
    "get",
    {
      op: "getNoteLike",
      summary: "自分のノートリアクション取得",
      tags: ["notes"],
      params: [acc, pathParam("postId", "ノート ID"), queryParam("homeId", "対象ホーム ID", true)],
      responses: { "200": jsonRes("リアクション") },
    },
  ],
  [
    "/api/line/{accountId}/notes/{postId}/likes",
    "get",
    {
      op: "listNoteLikes",
      summary: "ノートのリアクション一覧取得",
      tags: ["notes"],
      params: [acc, pathParam("postId", "ノート ID"), queryParam("homeId", "対象ホーム ID", true)],
      responses: { "200": jsonRes("リアクション一覧") },
    },
  ],
  [
    "/api/line/{accountId}/notes/{postId}/comments",
    "post",
    {
      op: "commentNote",
      summary: "ノートへコメント",
      tags: ["notes"],
      params: [acc, pathParam("postId", "ノート ID")],
      requestBody: body(["homeId"], {
        homeId: { type: "string" },
        text: { type: "string" },
        imageObjectId: { type: "string" },
      }),
      responses: { "200": jsonRes("コメント作成結果") },
    },
  ],
  [
    "/api/line/{accountId}/notes/media/{type}",
    "post",
    {
      op: "uploadNoteMedia",
      summary: "ノート用画像・動画アップロード",
      tags: ["notes"],
      params: [acc, pathParam("type", "image または video")],
      requestBody: {
        required: true,
        content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
      },
      responses: { "200": jsonRes("OBS object ID") },
    },
  ],
  [
    "/api/line/{accountId}/notes/comment-image",
    "post",
    {
      op: "uploadNoteCommentImage",
      summary: "ノートコメント用画像アップロード",
      tags: ["notes"],
      params: [acc],
      requestBody: {
        required: true,
        content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
      },
      responses: { "200": jsonRes("OBS object ID") },
    },
  ],
];
