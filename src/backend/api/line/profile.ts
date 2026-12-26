/**
 * api/line/profile.ts — BFF (/api/line) ルート: プロフィール・キャッシュ・メンバー・共通グループ
 *
 * api/line.ts が lineRouter にまとめる。
 */

import { MAX_RAW_MEDIA_BYTES, readLimitedBytes } from "../requestLimits.js";
import {
  getCommonGroupsForUser,
  fetchChatMembersDetailed,
  fetchContactsBatch,
  loadVylineProfileCache,
  updateMyProfile,
  updateMyProfileImage,
  updateMyProfileBackground,
} from "../../service/lineService.js";
import { handleError } from "./shared.js";
import {
  Account,
  AccountChat,
  createRoute,
  createRouter,
  errors,
  fail,
  jsonBody,
  object,
  ok,
  okWith,
  optional,
  param,
  queryText,
  rawBody,
  success,
  typed,
  z,
  type Result,
} from "../openapi.js";

type Contact = NonNullable<ReturnType<Result<typeof fetchContactsBatch>["get"]>>;
type WarmedProfile = Pick<
  Contact,
  "mid" | "displayName" | "thumbnailUrl" | "statusMessage" | "musicProfile"
> & { birthday: string | undefined; backgroundUrl: string | undefined };

export const profileRouter = createRouter()
  // ─── PATCH /line/:accountId/profile ───────────
  // Desktop: TalkService_updateProfileAttributes
  .openapi(
    createRoute({
      method: "patch",
      path: "/{accountId}/updateProfileAttributes",
      operationId: "updateProfileAttributes",
      summary: "プロフィール属性更新",
      description: "LINE: TalkService.updateProfileAttributes",
      tags: ["session"],
      request: {
        params: Account,
        body: jsonBody({
          displayName: optional(z.string()),
          statusMessage: optional(z.string()),
          phoneticName: optional(z.string()),
          musicProfile: optional(z.string()),
          allowSearchByUserid: optional(z.boolean()),
          allowSearchByEmail: optional(z.boolean()),
          hiddenFromList: optional(z.boolean()),
        }),
      },
      responses: {
        200: ok("プロフィール", { profile: typed<Result<typeof updateMyProfile>>() }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const profile = await updateMyProfile(accountId, body);
        return success(c, { profile });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/vyline/cache ───────────
  // Vyline ブランドのプロフィール/グループキャッシュ一括
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/vyline/cache",
      operationId: "getStorageUsage",
      summary: "プロフィールキャッシュ",
      tags: ["storage"],
      request: { params: Account },
      responses: { 200: okWith<Result<typeof loadVylineProfileCache>>("使用量サマリ"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const cache = await loadVylineProfileCache(accountId);
        return success(c, { ...cache });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── DELETE /line/:accountId/vyline/cache ─────────
  // 再取得可能な CDN / アイコンキャッシュだけを削除する。
  // 送信済みメディアは /saved-media で明示的に削除する。
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/vyline/cache",
      operationId: "clearCache",
      summary: "再取得可能なキャッシュを削除",
      tags: ["storage"],
      request: { params: Account },
      responses: { 200: ok("結果", { removed: z.number() }), ...errors },
    }),
    async (c) => {
      try {
        const [{ clearCdnCache }, { clearIconCache }] = await Promise.all([
          import("../../storage/cdnAssetCache.js"),
          import("../../storage/cdnAssetCache.js"),
        ]);
        const [cdnRemoved, iconRemoved] = await Promise.all([clearCdnCache(), clearIconCache()]);
        const removed = cdnRemoved + iconRemoved;
        return success(c, { removed });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/vyline/warm ───────────
  // { mids: string[] } — プロフィールをバッチ温める
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/vyline/warm",
      operationId: "warmCache",
      summary: "キャッシュウォーム",
      tags: ["storage"],
      request: { params: Account, body: jsonBody({ mids: optional(z.array(z.string())) }) },
      responses: {
        200: ok("結果", { profiles: typed<Record<string, WarmedProfile>>(), count: z.number() }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      const mids = body.mids?.slice(0, 200) ?? [];
      try {
        const map = await fetchContactsBatch(accountId, mids);
        const profiles = Object.fromEntries(
          [...map.entries()].map(([mid, p]) => [
            mid,
            {
              mid: p.mid,
              displayName: p.displayName,
              thumbnailUrl: p.thumbnailUrl,
              statusMessage: p.statusMessage,
              musicProfile: p.musicProfile,
              birthday: p.birthday?.display,
              backgroundUrl: p.backgroundUrl,
            },
          ]),
        );
        return success(c, { profiles, count: map.size });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/chats/:chatMid/members
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/getChatMembers/{chatMid}",
      operationId: "getChatMembers",
      summary: "チャットメンバー一覧取得",
      tags: ["chats"],
      request: { params: AccountChat },
      responses: {
        200: okWith<Result<typeof fetchChatMembersDetailed>>("メンバー配列"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      try {
        const result = await fetchChatMembersDetailed(accountId, chatMid);
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/profile/image ──────
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/profile/image",
      operationId: "updateProfileImage",
      summary: "プロフィール画像更新",
      description: "LINE: updateProfileAttributes + OBS uploadMediaByE2EE",
      tags: ["session"],
      request: { params: Account, body: rawBody("image/*", "画像バイナリ（最大16MiB）") },
      responses: { 200: okWith<Result<typeof updateMyProfileImage>>("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const bytes = await readLimitedBytes(c, MAX_RAW_MEDIA_BYTES);
        if (!bytes) return fail(c, 413, "file too large");
        const buf = bytes;
        if (buf.byteLength === 0) {
          return fail(c, 400, "empty body");
        }
        const mime = c.req.header("content-type") ?? "image/jpeg";
        const result = await updateMyProfileImage(accountId, buf, mime);
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/profile/background ─
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/profile/background",
      operationId: "updateProfileBackground",
      summary: "プロフィール背景画像更新",
      tags: ["session"],
      request: { params: Account, body: rawBody("image/*", "画像バイナリ（最大16MiB）") },
      responses: { 200: okWith<Result<typeof updateMyProfileBackground>>("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const bytes = await readLimitedBytes(c, MAX_RAW_MEDIA_BYTES);
        if (!bytes) return fail(c, 413, "file too large");
        const buf = bytes;
        if (buf.byteLength === 0) {
          return fail(c, 400, "empty body");
        }
        const mime = c.req.header("content-type") ?? "image/jpeg";
        const result = await updateMyProfileBackground(accountId, buf, mime);
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/common-groups/:targetMid ─
  // 共通のグループ（VylineCache 一括読み・RPC なし）
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/getCommonGroupIds/{targetMid}",
      operationId: "getCommonGroupIds",
      summary: "共通グループ一覧取得",
      description: "LINE: getCommonGroupIds",
      tags: ["contacts"],
      request: {
        params: Account.extend({ targetMid: param("対象ユーザー MID") }),
        query: object({ exclude: queryText("除くチャットの MID") }),
      },
      responses: {
        200: ok("グループ配列", {
          groups: z.array(typed<Result<typeof getCommonGroupsForUser>[number]>()),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const targetMid = c.req.param("targetMid");
      const { exclude } = c.req.valid("query");
      try {
        const groups = await getCommonGroupsForUser(
          accountId,
          targetMid,
          exclude ? { excludeChatMid: exclude } : undefined,
        );
        return success(c, { groups });
      } catch (err) {
        return handleError(err, c);
      }
    },
  );
