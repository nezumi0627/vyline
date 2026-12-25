import type { BaseClient } from "../mod.ts";
import type { LooseType } from "@vyline-dev/protocol/loose-types";

export const ALBUM_CHANNEL_ID = "1375220249";

export interface AlbumInfo {
  albumId: string;
  chatId: string;
  title?: string;
  photoCount?: number;
  createTime?: number;
  updateTime?: number;
}

export interface AlbumPhoto {
  id?: string | number;
  photoId?: string | number;
  oid?: string;
  obsResourceId?: { oid?: string; svc?: string; sid?: string };
  resourceType?: string;
  width?: number;
  height?: number;
}

export type AlbumsResponse = {
  code?: number;
  message?: string;
  result?: { albums: AlbumInfo[]; cursor?: string; nextCursor?: string; hasMore?: boolean };
};

export type AlbumPhotosResponse = {
  code?: number;
  message?: string;
  result?: { photos: AlbumPhoto[]; nextCursor?: string };
};

export type AlbumPhotoCreateInput = {
  obsResourceId: { oid: string; sid?: string; svc?: string };
  width: number;
  height: number;
  shotTime?: number;
  resourceType?: "IMAGE" | "VIDEO" | string;
};

export type AlbumResponse<T = LooseType> = {
  code: number;
  message?: string;
  result: T | null;
};

export function buildAlbumUrl(
  endpoint: string,
  path: string,
  query: Record<string, string | number | undefined> = {},
): string {
  const url = new URL(`https://${endpoint}/ext/album${path}`);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

const ALBUM_GATEWAY = "legy-jp.line-apps.com";
const ALBUM_OBS = "obs-jp.line-apps.com";
const STRIPPED_OBS_HEADERS = new Set(["host", "accept", "content-type", "x-lhm"]);

function isChannelAuthCode(code: unknown): boolean {
  const n = Number(code);
  return n === 401 || n === 101002;
}

function markReissued<T>(value: T, reissued: boolean): T {
  if (reissued && value && typeof value === "object") {
    Object.defineProperty(value, "channelTokenReissued", {
      value: true,
      enumerable: false,
      configurable: true,
    });
  }
  return value;
}

/** LINE Album JSON REST client (iOS 26.12.1 observed API). */
export class Album {
  private readonly client: BaseClient;
  private static readonly CHANNEL_ID = "1375220249";

  constructor(client: BaseClient) {
    this.client = client;
  }

  private async channelToken(reissue = false): Promise<string> {
    if (reissue) {
      return this.client.channelTokens.reissue(ALBUM_CHANNEL_ID, true);
    }
    return this.client.channelTokens.get(ALBUM_CHANNEL_ID, { approve: true });
  }

  private obsBaseHeaders(method: "GET" | "POST"): Record<string, string> {
    const raw = this.client.request.getHeader(method);
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (STRIPPED_OBS_HEADERS.has(key.toLowerCase())) continue;
      out[key] = value;
    }
    return out;
  }

  private async ensureMid(): Promise<string> {
    if (this.client.profile?.mid) return this.client.profile.mid;
    const talk = this.client.talk as
      | { getProfile?: () => Promise<typeof this.client.profile> }
      | undefined;
    if (typeof talk?.getProfile === "function") {
      const profile = await talk.getProfile();
      if (profile?.mid) {
        this.client.profile = profile;
        return profile.mid;
      }
    }
    throw new Error("Album API requires a logged-in profile");
  }

  private async json<T extends { code?: number; message?: string }>(
    path: string,
    query: Record<string, string | number | undefined>,
    extraHeaders: Record<string, string> = {},
    body?: unknown,
  ): Promise<T> {
    const mid = await this.ensureMid();
    const url = buildAlbumUrl(ALBUM_GATEWAY, path, query);
    const encodedBody = body === undefined ? new Uint8Array() : JSON.stringify(body);
    const invoke = async (token: string) =>
      this.client.fetch(url, {
        method: "POST",
        headers: {
          ...this.client.request.getHeader("GET"),
          accept: "application/json",
          "content-type": "application/json; charset=UTF-8",
          "X-Line-ChannelToken": token,
          "X-Line-Mid": mid,
          ...extraHeaders,
        },
        body: encodedBody,
      });

    let reissued = false;
    let response = await invoke(await this.channelToken(false));
    if (response.status === 401 || response.headers.get("x-lc") === "401") {
      await response.body?.cancel().catch(() => undefined);
      reissued = true;
      response = await invoke(await this.channelToken(true));
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw markReissued(new Error(`Album ${path} HTTP ${response.status}`), reissued);
    }
    let result = (await response.json()) as T;
    if (!reissued && isChannelAuthCode(result?.code)) {
      reissued = true;
      response = await invoke(await this.channelToken(true));
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw markReissued(new Error(`Album ${path} HTTP ${response.status}`), reissued);
      }
      result = (await response.json()) as T;
    }
    if (result.code !== undefined && result.code !== 0) {
      throw markReissued(new Error(`Album ${path} code=${result.code}: ${result.message ?? "unknown error"}`), reissued);
    }
    return result;
  }

  public list(options: {
    chatId: string;
    cursor?: string;
    orderBy?: string;
    include?: string;
  }): Promise<AlbumsResponse> {
    return this.json(
      "/api/v6/albums",
      {
        cursor: options.cursor ?? "",
        orderBy: options.orderBy ?? "createTimeDesc",
        include: options.include ?? "",
      },
      { "X-Line-Chat-Id": options.chatId, "x-lhm": "GET" },
    );
  }

  public preview(options: {
    chatId: string;
    pageSize?: number;
    thumbnailCount?: number;
    viewType?: string;
  }) {
    return this.json(
      "/api/v6/albums/preview",
      {
        pageSize: options.pageSize ?? 2,
        thumbnailCount: options.thumbnailCount ?? 1,
        viewType: options.viewType ?? "chatMenu",
      },
      { "X-Line-Chat-Id": options.chatId, "x-lhm": "GET" },
    );
  }

  public create(options: { chatId: string; title: string; modifyDuplicateTitle?: boolean }) {
    return this.json(
      "/api/v6/albums/create",
      {
        modifyDuplicateTitle: options.modifyDuplicateTitle === false ? "false" : "true",
      },
      { "X-Line-Chat-Id": options.chatId, "x-lhm": "POST" },
      { title: options.title },
    );
  }

  public update(options: { chatId: string; albumId: string | number; title: string }) {
    return this.json(
      `/api/v6/albums/${encodeURIComponent(String(options.albumId))}/update`,
      {},
      {
        "X-Line-Chat-Id": options.chatId,
        "x-lhm": "POST",
      },
      { title: options.title },
    );
  }

  public delete(options: { chatId: string; albumId: string | number }) {
    return this.json(
      `/api/v6/albums/${encodeURIComponent(String(options.albumId))}/delete`,
      {},
      {
        "X-Line-Chat-Id": options.chatId,
        "x-lhm": "POST",
      },
    );
  }

  public share(options: { chatId: string; albumId: string | number }) {
    return this.json(
      `/api/v6/albums/${encodeURIComponent(String(options.albumId))}/share`,
      {},
      {
        "X-Line-Chat-Id": options.chatId,
        "x-lhm": "POST",
      },
    );
  }

  public photos(options: {
    chatId: string;
    albumId: string | number;
    cursor?: string;
    pageSize?: number;
    orderBy?: string;
    include?: string;
    filterType?: string;
    targetUser?: string;
  }): Promise<AlbumPhotosResponse> {
    return this.json(
      `/api/v6/albums/${encodeURIComponent(String(options.albumId))}/photos`,
      {
        cursor: options.cursor ?? "",
        pageSize: options.pageSize ?? 100,
        orderBy: options.orderBy ?? "createTimeDesc",
        include: options.include ?? "album,countLimits",
        filterType: options.filterType ?? "all",
        targetUser: options.targetUser,
      },
      { "X-Line-Chat-Id": options.chatId, "x-lhm": "GET" },
    );
  }

  public addPhotos(options: {
    chatId: string;
    albumId: string | number;
    photos: AlbumPhotoCreateInput[];
  }) {
    const photos = options.photos.map((photo) => ({
      ...photo,
      obsResourceId: {
        sid: "a",
        svc: "album",
        ...photo.obsResourceId,
      },
    }));
    return this.json(
      `/api/v6/albums/${encodeURIComponent(String(options.albumId))}/photos/create`,
      {},
      {
        "X-Line-Chat-Id": options.chatId,
        "x-lhm": "POST",
      },
      { photos },
    );
  }

  public deletePhotos(options: {
    chatId: string;
    albumId: string | number;
    photoIds: Array<string | number>;
  }) {
    return this.json(
      `/api/v6/albums/${encodeURIComponent(String(options.albumId))}/photos/delete`,
      {},
      {
        "X-Line-Chat-Id": options.chatId,
        "x-lhm": "POST",
      },
      { photoIds: options.photoIds.map(String) },
    );
  }

  public async upload(options: {
    chatId: string;
    albumId: string | number;
    oid: string;
    data: Blob;
  }) {
    const params = {
      ver: "2.0",
      type: "image",
      name: `${options.oid}.jpeg`,
    };
    const url = `https://${ALBUM_OBS}/r/album/a/${encodeURIComponent(options.oid)}`;
    const obsParams = Buffer.from(JSON.stringify(params)).toString("base64");
    const invoke = async (token: string) =>
      this.client.fetch(url, {
        method: "POST",
        headers: {
          ...this.obsBaseHeaders("POST"),
          "X-Line-ChannelToken": token,
          "X-Line-Mid": options.chatId,
          "X-Line-Album": String(options.albumId),
          "Upload-Draft-Interop-Version": "6",
          "Upload-Complete": "?1",
          "content-type": "application/octet-stream",
          "content-length": String(options.data.size),
          "x-obs-params": obsParams,
        },
        body: options.data,
      });

    let reissued = false;
    let response = await invoke(await this.channelToken(false));
    if (response.status === 401 || response.headers.get("x-lc") === "401") {
      await response.body?.cancel().catch(() => undefined);
      reissued = true;
      response = await invoke(await this.channelToken(true));
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw markReissued(new Error(`Album upload ${options.oid} HTTP ${response.status}`), reissued);
    }
    const oid = response.headers.get("x-obs-oid") ?? options.oid;
    await response.body?.cancel().catch(() => undefined);
    return { oid };
  }

  public async download(options: {
    chatId: string;
    albumId: string | number;
    oid: string;
    mediaType?: "image" | "video";
  }): Promise<Response> {
    const suffix = options.mediaType === "video" ? "m1200" : "m1200";
    const url = `https://${ALBUM_OBS}/r/album/a/${encodeURIComponent(options.oid)}/${suffix}`;
    const invoke = async (token: string) =>
      this.client.fetch(url, {
        method: "GET",
        headers: {
          ...this.obsBaseHeaders("GET"),
          "X-Line-ChannelToken": token,
          "X-Line-Mid": options.chatId,
          "X-Line-Album": String(options.albumId),
        },
      });

    let reissued = false;
    let response = await invoke(await this.channelToken(false));
    if (response.status === 401 || response.headers.get("x-lc") === "401") {
      await response.body?.cancel().catch(() => undefined);
      reissued = true;
      response = await invoke(await this.channelToken(true));
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw markReissued(new Error(`Album media ${options.oid} HTTP ${response.status}`), reissued);
    }
    return response;
  }

  private async headers(): Promise<Record<string, string>> {
    const mid = await this.ensureMid();
    const token = await this.client.channelTokens.get(Album.CHANNEL_ID, { approve: true });
    return {
      "x-line-bdbtemplateversion": "v1",
      "x-lsr": "JP",
      "user-agent": this.client.request.userAgent,
      "x-line-channeltoken": token,
      "x-line-mid": mid,
      "x-line-access": this.client.authToken ?? "",
      "content-type": "application/json; charset=UTF-8",
      accept: "application/json",
    };
  }

  /** Album API の低レベル入口。個人／グループは chatMid を body に含めて指定する。 */
  public async call<T = LooseType>(options: {
    path: string;
    method?: "GET" | "POST" | "PUT" | "DELETE";
    query?: Record<string, string | number | undefined>;
    body?: LooseType;
  }): Promise<AlbumResponse<T>> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) query.set(key, String(value));
    }
    const suffix = query.size ? `?${query}` : "";
    const url = `https://${this.client.request.endpoint}/ext/album${options.path.startsWith("/") ? options.path : `/${options.path}`}${suffix}`;
    const invoke = async () =>
      this.client.fetch(url, {
        method: options.method ?? (options.body === undefined ? "GET" : "POST"),
        headers: await this.headers(),
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    let reissued = false;
    let response = await invoke();
    if (response.status === 401 || response.headers.get("x-lc") === "401") {
      await response.body?.cancel().catch(() => undefined);
      reissued = true;
      await this.client.channelTokens.reissue(Album.CHANNEL_ID, true);
      response = await invoke();
    }
    let json = (await response.json()) as AlbumResponse<T>;
    if (!reissued && isChannelAuthCode(json?.code)) {
      await this.client.channelTokens.reissue(Album.CHANNEL_ID, true);
      response = await invoke();
      json = (await response.json()) as AlbumResponse<T>;
    }
    return json;
  }
}
