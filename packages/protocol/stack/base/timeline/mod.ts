// deno-lint-ignore-file no-explicit-any
import { Buffer } from "node:buffer";
import crypto from "node:crypto";
import type { BaseClient } from "../mod.ts";
import type { LooseType } from "@vyline-dev/protocol/loose-types";

const CONTENT_GATEWAY = "legy-jp.line-apps.com";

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

export type TimelineResponse<T = LooseType> = {
  code: number;
  message: string;
  result: T;
};

export class Timeline {
  protected timelineToken: string | undefined;
  public timelineHeaders: Record<string, string | undefined> = {};
  client: BaseClient;
  constructor(client: BaseClient) {
    this.client = client;
  }

  public async initTimeline(forceReissue = false) {
    if (!this.client.profile?.mid) {
      const talk = this.client.talk as
        | { getProfile?: () => Promise<typeof this.client.profile> }
        | undefined;
      if (typeof talk?.getProfile === "function") {
        const profile = await talk.getProfile();
        if (profile?.mid) this.client.profile = profile;
      }
    }
    this.timelineToken = forceReissue
      ? await this.client.channelTokens.reissue("1341209850", true)
      : await this.client.channelTokens.get("1341209850", { approve: true });
    this.timelineHeaders = {
      "x-line-bdbtemplateversion": "v1",
      "x-lsr": "JP",
      "user-agent": this.client.request.userAgent,
      "x-line-channeltoken": this.timelineToken,
      "accept-encoding": "gzip",
      "x-line-global-config": "discover.enable=true; follow.enable=true; reboot.phase=scenario",
      "x-line-mid": this.client.profile?.mid,
      "x-line-access": this.client.authToken,
      "content-type": "application/json; charset=UTF-8",
      "x-line-application": this.client.request.systemType,
      "x-lal": "ja_JP",
      "x-lpv": "1",
    };
  }

  async #fetchJson(
    url: string,
    lhm: "GET" | "POST",
    init: { method?: string; body?: BodyInit } = {},
  ): Promise<TimelineResponse> {
    if (!this.timelineToken) await this.initTimeline(false);
    const invoke = () =>
      this.client.fetch(url, {
        ...init,
        headers: {
          ...this.timelineHeaders,
          "x-lhm": lhm,
        },
      });
    let reissued = false;
    let res = await invoke();
    if (res.status === 401 || res.headers.get("x-lc") === "401") {
      await res.body?.cancel().catch(() => undefined);
      reissued = true;
      await this.initTimeline(true);
      res = await invoke();
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw markReissued(new Error(`Timeline HTTP ${res.status}`), reissued);
    }
    let json = (await res.json()) as TimelineResponse;
    const code = Number(json?.code);
    if (!reissued && (code === 401 || code === 101002)) {
      reissued = true;
      await this.initTimeline(true);
      res = await invoke();
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw markReissued(new Error(`Timeline HTTP ${res.status}`), reissued);
      }
      json = (await res.json()) as TimelineResponse;
    }
    if (json?.code !== undefined && json.code !== 0) {
      throw markReissued(new Error(`Timeline code=${json.code}: ${json.message ?? "unknown error"}`), reissued);
    }
    return markReissued(json, reissued);
  }

  public async createPost(options: {
    homeId: string;
    text?: string;
    sharedPostId?: string;
    textSizeMode?: "AUTO" | "NORMAL";
    backgroundColor?: string;
    textAnimation?: "NONE" | "SLIDE" | "ZOOM" | "BUZZ" | "BOUNCE" | "BLINK";
    readPermissionType?: "ALL" | "FRIEND" | "GROUP" | "EVENT" | "NONE";
    readPermissionGids?: string[];
    holdingTime?: number;
    stickerIds?: string[];
    stickerPackageIds?: string[];
    locationLatitudes?: number[];
    locationLongitudes?: number[];
    locationNames?: string[];
    mediaObjectIds?: string[];
    mediaObjectTypes?: string[];
    sourceType?: string;
    contents?: LooseType;
    postInfo?: LooseType;
  }): Promise<TimelineResponse> {
    await this.initTimeline();
    const {
      homeId,
      text,
      sharedPostId,
      textSizeMode,
      backgroundColor,
      textAnimation,
      readPermissionType,
      readPermissionGids,
      holdingTime,
      stickerIds,
      stickerPackageIds,
      locationLatitudes,
      locationLongitudes,
      locationNames,
      mediaObjectIds,
      mediaObjectTypes,
      sourceType,
      contents: suppliedContents,
      postInfo: suppliedPostInfo,
    } = {
      textSizeMode: "NORMAL",
      backgroundColor: "#FFFFFF",
      textAnimation: "NONE",
      readPermissionType: "ALL",
      sourceType: "GROUPHOME",
      readPermissionGids: [],
      stickerIds: [],
      stickerPackageIds: [],
      locationLatitudes: [],
      locationLongitudes: [],
      locationNames: [],
      mediaObjectIds: [],
      mediaObjectTypes: [],
      ...options,
    };
    if (homeId[0] === "u") {
      throw new Error("Not support oto");
    }
    const params = new URLSearchParams({ homeId, sourceType, ruid: crypto.randomUUID() });
    const postInfo: LooseType = suppliedPostInfo ?? {
      readPermission: { homeID: homeId, type: readPermissionType, gids: readPermissionGids },
    };
    const stickers: {
      id: string;
      packageId: string;
      packageVersion: number;
      hasAnimation: boolean;
      hasSound: boolean;
      stickerResourceType: string;
    }[] = [];
    const locations: {
      latitude: number;
      longitude: number;
      name: string;
    }[] = [];
    const medias: { objectId: string; type: string; obsFace: string }[] = [];
    stickerIds.forEach((stickerId, stickerIndex) => {
      stickers.push({
        id: stickerId,
        packageId: stickerPackageIds[stickerIndex],
        packageVersion: 1,
        hasAnimation: true,
        hasSound: true,
        stickerResourceType: "ANIMATION",
      });
    });
    locationLatitudes.forEach((locationLatitude, locatioIndex) => {
      locations.push({
        latitude: locationLatitude,
        longitude: locationLongitudes[locatioIndex],
        name: locationNames[locatioIndex],
      });
    });
    mediaObjectIds.forEach((mediaObjectId, mediaIndex) => {
      medias.push({
        objectId: mediaObjectId,
        type: mediaObjectTypes[mediaIndex],
        obsFace: "[]",
      });
    });
    const contents: LooseType = suppliedContents ?? {
      textMeta: [],
      sticonMetas: [],
      contentsStyle: {
        textStyle: {
          textSizeMode: textSizeMode,
          backgroundColor: backgroundColor,
          textAnimation: textAnimation,
        },
        mediaStyle: { displayType: "GRID_1_A" },
      },
      stickers: stickers,
      locations: locations,
      media: medias.map((media) => ({
        objectId: media.objectId,
        type: media.type,
        serviceName: "privnote",
        obsNamespace: "post",
      })),
    };
    if (typeof holdingTime !== "undefined") {
      postInfo.holdingTime = holdingTime;
    }
    if (typeof text !== "undefined") {
      contents.text = text;
    }
    if (typeof sharedPostId !== "undefined") {
      contents.sharedPostId = sharedPostId;
    }
    const data = { postInfo, contents, sourceType, relatedContents: {} };
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/post/create.json?${params}`,
      "POST",
      { body: JSON.stringify(data), method: "POST" },
    );
  }

  public async deletePost(options: { homeId: string; postId: string }): Promise<TimelineResponse> {
    await this.initTimeline();
    const { homeId, postId } = { ...options };
    const params = new URLSearchParams({
      homeId,
      postId,
    });
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/post/delete.json?${params}`,
      "GET",
      { method: "POST" },
    );
  }

  public async getPost(options: { homeId: string; postId: string }): Promise<TimelineResponse> {
    await this.initTimeline();
    const { homeId, postId } = { ...options };
    const params = new URLSearchParams({
      homeId,
      postId,
    });
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/post/get.json?${params}`,
      "GET",
    );
  }

  public async listPost(options: {
    homeId: string;
    postId?: string;
    updatedTime?: number;
    sourceType?: string;
    postLimit?: number;
    showVideoPostsOnly?: boolean;
  }): Promise<TimelineResponse> {
    await this.initTimeline();
    const { homeId, postId, updatedTime, sourceType, postLimit, showVideoPostsOnly } = {
      sourceType: "GROUPHOME",
      postLimit: 20,
      showVideoPostsOnly: false,
      ...options,
    };
    const data: Record<string, string> = {
      homeId,
      sourceType,
      likeLimit: "0",
      commentLimit: "0",
      showVideoPostsOnly: String(showVideoPostsOnly),
      postLimit: String(postLimit),
    };
    if (postId) {
      data.postId = postId;
    }
    if (updatedTime) {
      data.updatedTime = updatedTime.toString();
    }
    const params = new URLSearchParams(data);
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/post/list.json?${params}`,
      "GET",
    );
  }

  public async updatePost(options: {
    homeId: string;
    postId: string;
    text?: string;
    sharedPostId?: string;
    textSizeMode?: "AUTO" | "NORMAL";
    backgroundColor?: string;
    textAnimation?: "NONE" | "SLIDE" | "ZOOM" | "BUZZ" | "BOUNCE" | "BLINK";
    holdingTime?: number;
    stickerIds?: string[];
    stickerPackageIds?: string[];
    locationLatitudes?: number[];
    locationLongitudes?: number[];
    locationNames?: string[];
    mediaObjectIds?: string[];
    mediaObjectTypes?: string[];
    contents?: LooseType;
  }): Promise<TimelineResponse> {
    await this.initTimeline();
    const {
      homeId,
      postId,
      text,
      sharedPostId,
      textSizeMode,
      backgroundColor,
      textAnimation,
      holdingTime,
      stickerIds,
      stickerPackageIds,
      locationLatitudes,
      locationLongitudes,
      locationNames,
      mediaObjectIds,
      mediaObjectTypes,
      contents: suppliedContents,
    } = {
      textSizeMode: "NORMAL",
      backgroundColor: "#FFFFFF",
      textAnimation: "NONE",
      stickerIds: [],
      stickerPackageIds: [],
      locationLatitudes: [],
      locationLongitudes: [],
      locationNames: [],
      mediaObjectIds: [],
      mediaObjectTypes: [],
      ...options,
    };
    if (!homeId) {
      throw new Error("homeId is required");
    }
    if (!postId) {
      throw new Error("postId is required");
    }
    const postInfo: LooseType = {
      postId: postId,
      editableContents: ["ALL"],
      readPermission: {
        homeID: homeId,
      },
    };
    const stickers: {
      id: string;
      packageId: string;
      packageVersion: number;
      hasAnimation: boolean;
      hasSound: boolean;
      stickerResourceType: string;
    }[] = [];
    const locations: {
      latitude: number;
      longitude: number;
      name: string;
    }[] = [];
    const medias: { objectId: string; type: string; obsFace: string }[] = [];
    stickerIds.forEach((stickerId, stickerIndex) => {
      stickers.push({
        id: stickerId,
        packageId: stickerPackageIds[stickerIndex],
        packageVersion: 1,
        hasAnimation: true,
        hasSound: true,
        stickerResourceType: "ANIMATION",
      });
    });
    locationLatitudes.forEach((locationLatitude, locatioIndex) => {
      locations.push({
        latitude: locationLatitude,
        longitude: locationLongitudes[locatioIndex],
        name: locationNames[locatioIndex],
      });
    });
    mediaObjectIds.forEach((mediaObjectId, mediaIndex) => {
      medias.push({
        objectId: mediaObjectId,
        type: mediaObjectTypes[mediaIndex],
        obsFace: "[]",
      });
    });
    const contents: LooseType = suppliedContents ?? {
      sticonMetas: [],
      contentsStyle: {
        textStyle:
          textSizeMode || textAnimation
            ? {
                textSizeMode: textSizeMode,
                textAnimation: textAnimation,
              }
            : {},
        stickerStyle: backgroundColor
          ? {
              backgroundColor: backgroundColor,
            }
          : {},
        mediaStyle: {},
      },
      stickers: stickers,
      textMeta: [],
      locations: locations,
      media: medias,
    };
    if (typeof holdingTime !== "undefined") {
      postInfo.holdingTime = holdingTime;
    }
    if (typeof text !== "undefined") {
      contents.text = text;
    }
    if (typeof sharedPostId !== "undefined") {
      contents.sharedPostId = sharedPostId;
    }
    const data = { postInfo: postInfo, contents: contents };
    const params = new URLSearchParams({
      homeId: homeId,
    });
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/post/update.json?${params}`,
      "POST",
      { body: JSON.stringify(data), method: "POST" },
    );
  }

  public async likePost(options: {
    contentId: string; // postId
    homeId: string;
    likeType?: "1003" | "1001" | "1002" | "1004" | "1006" | "1005"; // 1003: GOOD, 1001: LOVE, 1002: FUNNY, 1004: AMAZING, 1006: SAD, 1005: SURPRISED
    sourceType?: string;
  }): Promise<TimelineResponse> {
    await this.initTimeline();
    const { contentId, homeId, likeType, sourceType } = {
      likeType: "1003",
      sourceType: "GROUPHOME_END",
      ...options,
    };
    const params = new URLSearchParams({
      homeId,
    });
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/like/create.json?${params}`,
      "POST",
      {
        method: "POST",
        body: JSON.stringify({
          sourceType,
          likeType,
          contentId,
        }),
      },
    );
  }

  public async unlikePost(options: { contentId: string; homeId: string; sourceType?: string }): Promise<TimelineResponse> {
    await this.initTimeline();
    const params = new URLSearchParams({
      homeId: options.homeId,
      sourceType: options.sourceType ?? "GROUPHOME_END",
      contentId: options.contentId,
    });
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/like/cancel.json?${params}`,
      "POST",
      { method: "POST" },
    );
  }

  public async getLike(options: { contentId: string; homeId: string }): Promise<TimelineResponse> {
    await this.initTimeline();
    const params = new URLSearchParams({ contentId: options.contentId, parentType: "activity", homeId: options.homeId });
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/like/get.json?${params}`,
      "GET",
    );
  }

  public async listLikes(options: { contentId: string; homeId: string; sourceType?: string }): Promise<TimelineResponse> {
    await this.initTimeline();
    const params = new URLSearchParams({
      homeId: options.homeId,
      includes: "ALL,GROUPED,STATS",
      sourceType: options.sourceType ?? "TALKROOM",
      contentId: options.contentId,
    });
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/like/getList.json?${params}`,
      "GET",
    );
  }

  public async createComment(options: {
    contentId: string; // postId
    commentText: string;
    homeId: string;
    sourceType?: string;
    contentsList?: LooseType[];
  }): Promise<TimelineResponse> {
    await this.initTimeline();
    const { contentId, commentText, homeId, sourceType, contentsList } = {
      sourceType: "GROUPHOME_END",
      contentsList: [],
      ...options,
    };
    const params = new URLSearchParams({
      sourceType,
      homeId,
    });
    const body = {
      commentText,
      contentId,
      contentsList,
    };
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/comment/create.json?${params}`,
      "POST",
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  }

  public async listComments(options: {
    contentId: string;
    homeId: string;
    sourceType?: string;
  }): Promise<TimelineResponse> {
    await this.initTimeline();
    const params = new URLSearchParams({
      contentId: options.contentId,
      homeId: options.homeId,
      sourceType: options.sourceType ?? "GROUPHOME_END",
    });
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/comment/getList.json?${params}`,
      "GET",
    );
  }

  public async deleteComment(options: {
    contentId: string;
    commentId: string;
    homeId: string;
    sourceType?: string;
  }): Promise<TimelineResponse> {
    await this.initTimeline();
    const params = new URLSearchParams({
      homeId: options.homeId,
      sourceType: options.sourceType ?? "GROUPHOME_END",
    });
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/comment/delete.json?${params}`,
      "POST",
      {
        method: "POST",
        body: JSON.stringify({ contentId: options.contentId, commentId: options.commentId }),
      },
    );
  }

  public async likeComment(options: {
    commentId: string;
    homeId: string;
    likeType?: "1003" | "1001" | "1002" | "1004" | "1006" | "1005";
  }): Promise<TimelineResponse> {
    await this.initTimeline();
    const params = new URLSearchParams({ homeId: options.homeId });
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/like/create.json?${params}`,
      "POST",
      {
        method: "POST",
        body: JSON.stringify({
          sourceType: "GROUPHOME_END",
          parentType: "comment",
          contentId: options.commentId,
          likeType: options.likeType ?? "1003",
        }),
      },
    );
  }

  public async unlikeComment(options: { commentId: string; homeId: string }): Promise<TimelineResponse> {
    await this.initTimeline();
    const params = new URLSearchParams({
      homeId: options.homeId,
      sourceType: "GROUPHOME_END",
      parentType: "comment",
      contentId: options.commentId,
    });
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/like/cancel.json?${params}`,
      "POST",
      { method: "POST" },
    );
  }

  public async sharePost(options: {
    postId: string;
    homeId: string;
  }): Promise<TimelineResponse> {
    const { postId, homeId } = {
      ...options,
    };
    await this.initTimeline();
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/post/share.json?${new URLSearchParams({ homeId, ruid: crypto.randomUUID() })}`,
      "POST",
      {
        method: "POST",
        body: JSON.stringify({ postId }),
      },
    );
  }

  public async getGroupHomeUpdates(revision: number): Promise<TimelineResponse> {
    await this.initTimeline();
    return await this.#fetchJson(
      `https://${CONTENT_GATEWAY}/ext/note/nt/api/v57/grouphome/isnew.json?${new URLSearchParams({ revision: String(revision) })}`,
      "GET",
      {
        method: "POST",
        body: "",
      },
    );
  }

  /** Upload Note post media using the legacy timeline-authenticated OBS endpoint. */
  public async uploadNoteMedia(
    type: "image" | "video",
    data: Blob,
  ): Promise<{ objId: string; objHash: string }> {
    await this.initTimeline();
    const objId = crypto
      .createHash("md5")
      .update(`${this.client.profile!.mid}-${Date.now()}`)
      .digest("hex");
    const res = await this.#uploadObjNhn("myhome/h", objId, type, data);
    return { objId, objHash: res.headers.get("x-obs-hash") ?? "" };
  }

  /**
   * Uploads an image into the myhome comment OBS space (`myhome/cmt`) for use in
   * a Note comment's `contentsList` media entry (`{ categoryId: "media", extData:
   * { objectId, type: "PHOTO", obsNamespace: "cmt", serviceName: "myhome", … } }`).
   *
   * Unlike {@link uploadNoteMedia}, the server assigns the object id here, so the
   * returned `objId` comes from the response `x-obs-oid` — reusing a client-chosen
   * id would leave the comment referencing a non-existent object (renders broken).
   * Note comments accept images only (video comments are not supported by LINE).
   */
  public async uploadNoteCommentImage(data: Blob): Promise<{ objId: string; objHash: string }> {
    await this.initTimeline();
    const seed = crypto
      .createHash("md5")
      .update(`${this.client.profile!.mid}-${Date.now()}`)
      .digest("hex");
    const res = await this.#uploadObjNhn("myhome/cmt", seed, "image", data);
    return {
      objId: res.headers.get("x-obs-oid") ?? seed,
      objHash: res.headers.get("x-obs-hash") ?? "",
    };
  }

  async #uploadObjNhn(
    obsPath: string,
    oid: string,
    type: "image" | "video",
    data: Blob,
  ): Promise<Response> {
    const contentType = type === "video" ? "video/mp4" : "image/jpeg";
    const params = {
      name: `${oid}.${type === "video" ? "mp4" : "jpg"}`,
      oid,
      type,
      ver: "2.0",
    };
    const body = new Blob([data], { type: contentType });
    const obsParams = Buffer.from(JSON.stringify(params)).toString("base64");
    const invoke = () =>
      this.client.fetch(`https://obs.line-apps.com/${obsPath}/upload.nhn`, {
        method: "POST",
        headers: {
          ...this.timelineHeaders,
          "content-type": contentType,
          "content-length": String(body.size),
          "x-obs-params": obsParams,
        },
        body,
      });
    let reissued = false;
    let res: Response = await invoke();
    if (res.status === 401 || res.headers.get("x-lc") === "401") {
      await res.body?.cancel().catch(() => undefined);
      reissued = true;
      await this.initTimeline(true);
      res = await invoke();
    }
    if (res.status !== 201) {
      await res.body?.cancel().catch(() => undefined);
      throw markReissued(new Error(`Note media upload failed (${obsPath}): HTTP ${res.status}`), reissued);
    }
    return res;
  }
}
