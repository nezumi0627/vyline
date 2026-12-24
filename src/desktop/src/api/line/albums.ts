/**
 * api/line/albums.ts — api.line の アルバム。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import { request, requestBlob } from "../http.js";

export const lineAlbums = {
  list: (accountId: string, query: Record<string, string> = {}) => {
    const qs = new URLSearchParams(query).toString();
    return request<unknown>("GET", `/line/${accountId}/albums${qs ? `?${qs}` : ""}`);
  },
  preview: (accountId: string, chatId: string) =>
    request<unknown>(
      "GET",
      `/line/${accountId}/albums/preview?chatId=${encodeURIComponent(chatId)}`,
    ),
  create: (accountId: string, chatId: string, title: string) =>
    request<unknown>("POST", `/line/${accountId}/albums`, { chatId, title }),
  rename: (accountId: string, albumId: string, chatId: string, title: string) =>
    request<unknown>("PATCH", `/line/${accountId}/albums/${encodeURIComponent(albumId)}`, {
      chatId,
      title,
    }),
  remove: (accountId: string, albumId: string, chatId: string) =>
    request<unknown>(
      "DELETE",
      `/line/${accountId}/albums/${encodeURIComponent(albumId)}?chatId=${encodeURIComponent(chatId)}`,
    ),
  share: (accountId: string, albumId: string, chatId: string) =>
    request<unknown>("POST", `/line/${accountId}/albums/${encodeURIComponent(albumId)}/share`, {
      chatId,
    }),
  uploadMedia: (accountId: string, albumId: string, chatId: string, blob: Blob) =>
    requestBlob<{ oid: string }>(
      "POST",
      `/line/${accountId}/albums/${encodeURIComponent(albumId)}/media?chatId=${encodeURIComponent(chatId)}`,
      blob,
    ),
  addPhotos: (
    accountId: string,
    albumId: string,
    chatId: string,
    photos: Array<{
      obsResourceId: { oid: string; sid?: string; svc?: string };
      width: number;
      height: number;
      shotTime?: number;
      resourceType?: string;
    }>,
  ) =>
    request<unknown>("POST", `/line/${accountId}/albums/${encodeURIComponent(albumId)}/photos`, {
      chatId,
      photos,
    }),
  deletePhotos: (accountId: string, albumId: string, chatId: string, photoIds: string[]) =>
    request<unknown>("DELETE", `/line/${accountId}/albums/${encodeURIComponent(albumId)}/photos`, {
      chatId,
      photoIds,
    }),
  photos: (
    accountId: string,
    albumId: string,
    chatId: string,
    query: Record<string, string> = {},
  ) => {
    const qs = new URLSearchParams({ chatId, ...query }).toString();
    return request<unknown>(
      "GET",
      `/line/${accountId}/albums/${encodeURIComponent(albumId)}/photos?${qs}`,
    );
  },
  mediaUrl: (
    accountId: string,
    albumId: string,
    oid: string,
    chatId: string,
    mediaType: "image" | "video" = "image",
  ) =>
    `/api/line/${accountId}/albums/${encodeURIComponent(albumId)}/media/${encodeURIComponent(oid)}?${new URLSearchParams({ chatId, mediaType })}`,
};
