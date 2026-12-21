/**
 * api/line/notes.ts — api.line の ノート。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import { request, requestBlob } from "../http.js";

export const lineNotes = {
  list: (accountId: string, homeId: string) =>
    request<unknown>("GET", `/line/${accountId}/notes?homeId=${encodeURIComponent(homeId)}`),
  updates: (accountId: string, revision: number) =>
    request<unknown>(
      "POST",
      `/line/${accountId}/notes/updates?revision=${encodeURIComponent(String(revision))}`,
    ),
  get: (accountId: string, homeId: string, postId: string) =>
    request<unknown>(
      "GET",
      `/line/${accountId}/notes/${encodeURIComponent(postId)}?homeId=${encodeURIComponent(homeId)}`,
    ),
  create: (
    accountId: string,
    input: {
      homeId: string;
      text?: string;
      sharedPostId?: string;
      stickerIds?: string[];
      stickerPackageIds?: string[];
      mediaObjectIds?: string[];
      mediaObjectTypes?: string[];
      contents?: Record<string, unknown>;
      postInfo?: Record<string, unknown>;
    },
  ) => request<unknown>("POST", `/line/${accountId}/notes`, input),
  update: (
    accountId: string,
    postId: string,
    input: {
      homeId: string;
      text?: string;
      sharedPostId?: string;
      stickerIds?: string[];
      stickerPackageIds?: string[];
      mediaObjectIds?: string[];
      mediaObjectTypes?: string[];
      contents?: Record<string, unknown>;
      postInfo?: Record<string, unknown>;
    },
  ) => request<unknown>("PATCH", `/line/${accountId}/notes/${encodeURIComponent(postId)}`, input),
  remove: (accountId: string, homeId: string, postId: string) =>
    request<unknown>(
      "DELETE",
      `/line/${accountId}/notes/${encodeURIComponent(postId)}?homeId=${encodeURIComponent(homeId)}`,
    ),
  share: (accountId: string, postId: string, homeId: string) =>
    request<unknown>("POST", `/line/${accountId}/notes/${encodeURIComponent(postId)}/share`, {
      homeId,
    }),
  like: (accountId: string, postId: string, homeId: string, likeType?: string) =>
    request<unknown>("POST", `/line/${accountId}/notes/${encodeURIComponent(postId)}/like`, {
      homeId,
      likeType,
    }),
  unlike: (accountId: string, postId: string, homeId: string) =>
    request<unknown>(
      "DELETE",
      `/line/${accountId}/notes/${encodeURIComponent(postId)}/like?homeId=${encodeURIComponent(homeId)}`,
    ),
  getLike: (accountId: string, postId: string, homeId: string) =>
    request<unknown>(
      "GET",
      `/line/${accountId}/notes/${encodeURIComponent(postId)}/like?homeId=${encodeURIComponent(homeId)}`,
    ),
  listLikes: (accountId: string, postId: string, homeId: string) =>
    request<unknown>(
      "GET",
      `/line/${accountId}/notes/${encodeURIComponent(postId)}/likes?homeId=${encodeURIComponent(homeId)}`,
    ),
  comment: (
    accountId: string,
    postId: string,
    homeId: string,
    text?: string,
    imageObjectId?: string,
  ) =>
    request<unknown>("POST", `/line/${accountId}/notes/${encodeURIComponent(postId)}/comments`, {
      homeId,
      text,
      imageObjectId,
    }),
  comments: (accountId: string, postId: string, homeId: string) =>
    request<unknown>(
      "GET",
      `/line/${accountId}/notes/${encodeURIComponent(postId)}/comments?homeId=${encodeURIComponent(homeId)}`,
    ),
  deleteComment: (accountId: string, postId: string, commentId: string, homeId: string) =>
    request<unknown>(
      "DELETE",
      `/line/${accountId}/notes/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}?homeId=${encodeURIComponent(homeId)}`,
    ),
  likeComment: (accountId: string, commentId: string, homeId: string, likeType?: string) =>
    request<unknown>(
      "POST",
      `/line/${accountId}/notes/comments/${encodeURIComponent(commentId)}/like`,
      { homeId, likeType },
    ),
  unlikeComment: (accountId: string, commentId: string, homeId: string) =>
    request<unknown>(
      "DELETE",
      `/line/${accountId}/notes/comments/${encodeURIComponent(commentId)}/like?homeId=${encodeURIComponent(homeId)}`,
    ),
  uploadMedia: (accountId: string, type: "image" | "video", blob: Blob) =>
    requestBlob<{ objId: string; objHash: string }>(
      "POST",
      `/line/${accountId}/notes/media/${type}`,
      blob,
    ),
  uploadCommentImage: (accountId: string, blob: Blob) =>
    requestBlob<{ objId: string; objHash: string }>(
      "POST",
      `/line/${accountId}/notes/comment-image`,
      blob,
    ),
};
