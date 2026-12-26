/**
 * api/line/notes.ts — api.line の ノート。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import type { InferRequestType, InferResponseType } from "hono/client";
import { encodeParams, requestBlob, rpc, rpcOk } from "../http.js";
import type { notesRouter } from "../../../../backend/api/line/notes.js";

const notes = rpc<typeof notesRouter>("/line")[":accountId"].notes;
const note = notes[":postId"];
const comment = notes.comments[":commentId"];

type LikeType = InferRequestType<typeof note.like.$post>["json"]["likeType"];
type NoteInput = InferRequestType<typeof notes.$post>["json"];
/** `requestBlob` は失敗を例外にするので、成功の応答だけを返り値の型にする。 */
type Uploaded<T> = Exclude<InferResponseType<T>, { ok: false }>;

export const lineNotes = {
  list: (accountId: string, homeId: string) =>
    rpcOk(notes.$get({ param: encodeParams({ accountId }), query: { homeId } })),
  updates: (accountId: string, revision: number) =>
    rpcOk(
      notes.updates.$post({
        param: encodeParams({ accountId }),
        query: { revision: String(revision) },
      }),
    ),
  get: (accountId: string, homeId: string, postId: string) =>
    rpcOk(note.$get({ param: encodeParams({ accountId, postId }), query: { homeId } })),
  create: (accountId: string, json: NoteInput) =>
    rpcOk(notes.$post({ param: encodeParams({ accountId }), json })),
  update: (accountId: string, postId: string, json: NoteInput) =>
    rpcOk(note.$patch({ param: encodeParams({ accountId, postId }), json })),
  remove: (accountId: string, homeId: string, postId: string) =>
    rpcOk(note.$delete({ param: encodeParams({ accountId, postId }), query: { homeId } })),
  share: (accountId: string, postId: string, homeId: string) =>
    rpcOk(note.share.$post({ param: encodeParams({ accountId, postId }), json: { homeId } })),
  like: (accountId: string, postId: string, homeId: string, likeType?: string) =>
    rpcOk(
      note.like.$post({
        param: encodeParams({ accountId, postId }),
        json: { homeId, likeType: likeType as LikeType },
      }),
    ),
  unlike: (accountId: string, postId: string, homeId: string) =>
    rpcOk(note.like.$delete({ param: encodeParams({ accountId, postId }), query: { homeId } })),
  getLike: (accountId: string, postId: string, homeId: string) =>
    rpcOk(note.like.$get({ param: encodeParams({ accountId, postId }), query: { homeId } })),
  listLikes: (accountId: string, postId: string, homeId: string) =>
    rpcOk(note.likes.$get({ param: encodeParams({ accountId, postId }), query: { homeId } })),
  comment: (
    accountId: string,
    postId: string,
    homeId: string,
    text?: string,
    imageObjectId?: string,
  ) =>
    rpcOk(
      note.comments.$post({
        param: encodeParams({ accountId, postId }),
        json: { homeId, text, imageObjectId },
      }),
    ),
  comments: (accountId: string, postId: string, homeId: string) =>
    rpcOk(note.comments.$get({ param: encodeParams({ accountId, postId }), query: { homeId } })),
  deleteComment: (accountId: string, postId: string, commentId: string, homeId: string) =>
    rpcOk(
      note.comments[":commentId"].$delete({
        param: encodeParams({ accountId, postId, commentId }),
        query: { homeId },
      }),
    ),
  likeComment: (accountId: string, commentId: string, homeId: string, likeType?: string) =>
    rpcOk(
      comment.like.$post({
        param: encodeParams({ accountId, commentId }),
        json: { homeId, likeType: likeType as LikeType },
      }),
    ),
  unlikeComment: (accountId: string, commentId: string, homeId: string) =>
    rpcOk(
      comment.like.$delete({ param: encodeParams({ accountId, commentId }), query: { homeId } }),
    ),
  uploadMedia: (accountId: string, type: "image" | "video", blob: Blob) =>
    requestBlob<Uploaded<(typeof notes.media)[":type"]["$post"]>>(
      "POST",
      `/line/${accountId}/notes/media/${type}`,
      blob,
    ),
  uploadCommentImage: (accountId: string, blob: Blob) =>
    requestBlob<Uploaded<(typeof notes)["comment-image"]["$post"]>>(
      "POST",
      `/line/${accountId}/notes/comment-image`,
      blob,
    ),
};
