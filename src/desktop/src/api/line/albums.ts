/**
 * api/line/albums.ts — api.line の アルバム。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import type { InferRequestType, InferResponseType } from "hono/client";
import { encodeParams, requestBlob, rpc, rpcJson } from "../http.js";
import type { albumsRouter } from "../../../../backend/api/line/albums.js";

const albums = rpc<typeof albumsRouter>("/line")[":accountId"].albums;
const album = albums[":albumId"];

type AlbumsQuery = InferRequestType<typeof albums.$get>["query"];
type PhotosQuery = InferRequestType<typeof album.photos.$get>["query"];
type NewPhotos = InferRequestType<typeof album.photos.$post>["json"]["photos"];

export const lineAlbums = {
  list: (accountId: string, query: AlbumsQuery) =>
    rpcJson(albums.$get({ param: encodeParams({ accountId }), query })),
  preview: (accountId: string, chatId: string) =>
    rpcJson(albums.preview.$get({ param: encodeParams({ accountId }), query: { chatId } })),
  create: (accountId: string, chatId: string, title: string) =>
    rpcJson(albums.$post({ param: encodeParams({ accountId }), json: { chatId, title } })),
  rename: (accountId: string, albumId: string, chatId: string, title: string) =>
    rpcJson(album.$patch({ param: encodeParams({ accountId, albumId }), json: { chatId, title } })),
  remove: (accountId: string, albumId: string, chatId: string) =>
    rpcJson(album.$delete({ param: encodeParams({ accountId, albumId }), query: { chatId } })),
  share: (accountId: string, albumId: string, chatId: string) =>
    rpcJson(album.share.$post({ param: encodeParams({ accountId, albumId }), json: { chatId } })),
  uploadMedia: (accountId: string, albumId: string, chatId: string, blob: Blob) =>
    requestBlob<Exclude<InferResponseType<typeof album.media.$post>, { ok: false }>>(
      "POST",
      `/line/${accountId}/albums/${encodeURIComponent(albumId)}/media?chatId=${encodeURIComponent(chatId)}`,
      blob,
    ),
  addPhotos: (accountId: string, albumId: string, chatId: string, photos: NewPhotos) =>
    rpcJson(
      album.photos.$post({ param: encodeParams({ accountId, albumId }), json: { chatId, photos } }),
    ),
  deletePhotos: (accountId: string, albumId: string, chatId: string, photoIds: string[]) =>
    rpcJson(
      album.photos.$delete({
        param: encodeParams({ accountId, albumId }),
        json: { chatId, photoIds },
      }),
    ),
  photos: (
    accountId: string,
    albumId: string,
    chatId: string,
    query: Omit<PhotosQuery, "chatId"> = {},
  ) =>
    rpcJson(
      album.photos.$get({
        param: encodeParams({ accountId, albumId }),
        query: { chatId, ...query },
      }),
    ),
  mediaUrl: (
    accountId: string,
    albumId: string,
    oid: string,
    chatId: string,
    mediaType: "image" | "video" = "image",
  ) =>
    `/api/line/${accountId}/albums/${encodeURIComponent(albumId)}/media/${encodeURIComponent(oid)}?${new URLSearchParams({ chatId, mediaType })}`,
};
