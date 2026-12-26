/**
 * api/line/manage.ts — BFF (/api/line) ルート: チャット設定・連絡先・ブロック・リアクション・作成・招待・プロキシ
 *
 * api/line.ts が lineRouter にまとめる。
 */

import { MAX_RAW_MEDIA_BYTES, readLimitedBytes } from "../requestLimits.js";
import { getProxyConfig, setProxyConfig } from "../../proxyConfig.js";
import { getFeatureLocks, unbanCreateGroup } from "../../storage/featureLocks.js";
import {
  leaveChat,
  blockContactMid,
  setNotificationsEnabled,
  unblockContactMid,
  reactToMessage,
  runAccountIndex,
  updateChatName,
  updateChatPicture,
  updateGroupNotifications,
  updateGroupJoinTicket,
  renameContact,
  deleteContactMid,
  getBlockedContactIds,
  verifyFriendBlockStatus,
  createGroupChat,
  inviteToGroupChat,
  fetchBuddyChatBar,
  requireClient,
} from "../../service/lineService.js";
import { handleError } from "./shared.js";
import { childLogger } from "../../logger.js";
import {
  Account,
  AccountChat,
  array,
  createRoute,
  createRouter,
  errors,
  fail,
  failure,
  flag,
  jsonBody,
  object,
  ok,
  okWith,
  optional,
  optionalBody,
  param,
  params,
  rawBody,
  success,
  typed,
  z,
  type Result,
} from "../openapi.js";

const log = childLogger("bff:line");

export const manageRouter = createRouter()
  // ─── PATCH /line/:accountId/chats/:chatMid ────
  // Desktop: TalkService_updateChat (NAME)
  .openapi(
    createRoute({
      method: "patch",
      path: "/{accountId}/chats/{chatMid}",
      operationId: "updateChat",
      summary: "チャット名を更新",
      description: "LINE: TalkService.updateChat (NAME)",
      tags: ["chats"],
      request: {
        params: AccountChat,
        body: jsonBody({ name: z.string({ error: "required" }).trim().min(1, "required") }),
      },
      responses: { 200: ok("結果"), 400: failure("name が空"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      const body = c.req.valid("json");
      try {
        await updateChatName(accountId, chatMid, body.name);
        return success(c);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/chats/:chatMid/chatbar ────
  // 公式アカウントのチャットバー（リッチメニュー）取得。
  // chatMid は直接トークの相手 MID（公式アカウントの buddyMid）。
  // 取得失敗時は chatBar: null を返すベストエフォート（トーク自体は開ける）。
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/chats/{chatMid}/chatbar",
      operationId: "getBuddyChatBar",
      summary: "公式アカウントのチャットバー（リッチメニュー）取得",
      description:
        "LINE: BuddyService.getBuddyChatBarV2（前段に getBuddyDetailWithPersonal で richMenuId を取得）。取得失敗時は chatBar を null で返すベストエフォート",
      tags: ["chats"],
      request: { params: AccountChat },
      responses: { 200: okWith<Result<typeof fetchBuddyChatBar>>("チャットバー情報"), ...errors },
    }),
    async (c) => {
      const { accountId, chatMid } = c.req.param();
      try {
        const client = requireClient(accountId);
        const result = await fetchBuddyChatBar(client, chatMid);
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "patch",
      path: "/{accountId}/chats/{chatMid}/settings",
      operationId: "updateGroupSettings",
      summary: "グループの通知・招待リンクの設定を更新",
      description: "どちらか 1 つを指定する。両方あるときは notificationDisabled だけを更新する",
      tags: ["chats"],
      request: {
        params: AccountChat,
        body: jsonBody({
          notificationDisabled: optional(z.boolean()),
          preventedJoinByTicket: optional(z.boolean()),
        }),
      },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const { accountId, chatMid } = c.req.param();
      const body = c.req.valid("json");
      try {
        if (typeof body.notificationDisabled === "boolean") {
          await updateGroupNotifications(accountId, chatMid, body.notificationDisabled);
        } else if (typeof body.preventedJoinByTicket === "boolean") {
          await updateGroupJoinTicket(accountId, chatMid, body.preventedJoinByTicket);
        } else {
          return fail(c, 400, "group setting required");
        }
        return success(c);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/chats/:chatMid/picture
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/chats/{chatMid}/picture",
      operationId: "updateChatPicture",
      summary: "グループ画像更新",
      description: "LINE: updateChat (PICTURE_STATUS) + OBS アップロード",
      tags: ["chats"],
      request: { params: AccountChat, body: rawBody("image/*", "画像バイナリ（最大16MiB）") },
      responses: { 200: okWith<Result<typeof updateChatPicture>>("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      try {
        const bytes = await readLimitedBytes(c, MAX_RAW_MEDIA_BYTES);
        if (!bytes) return fail(c, 413, "file too large");
        const buf = bytes;
        if (buf.byteLength === 0) {
          return fail(c, 400, "empty body");
        }
        const mime = c.req.header("content-type") ?? "image/jpeg";
        const result = await updateChatPicture(accountId, chatMid, buf, mime);
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── PATCH /line/:accountId/contacts/:mid ─────
  // Desktop: TalkService_updateContactSetting (display name override)
  .openapi(
    createRoute({
      method: "patch",
      path: "/{accountId}/updateContactSetting/{mid}",
      operationId: "updateContactSetting",
      summary: "連絡先の表示名 override を更新",
      description:
        "LINE: TalkService.updateContactSetting。未指定は null として override を解除する",
      tags: ["contacts"],
      request: {
        params: Account.extend({ mid: param("対象 MID") }),
        body: jsonBody({ displayNameOverride: z.string().nullish() }),
      },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const mid = c.req.param("mid");
      const body = c.req.valid("json");
      try {
        await renameContact(accountId, {
          mid,
          displayNameOverride: body.displayNameOverride ?? null,
        });
        return success(c);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/contacts/{mid}",
      operationId: "deleteContact",
      summary: "友だち削除",
      tags: ["contacts"],
      request: { params: Account.extend({ mid: param("対象 MID") }) },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const { accountId, mid } = c.req.param();
      try {
        await deleteContactMid(accountId, mid);
        return success(c);
      } catch (err) {
        if (err instanceof Error && err.message === "user MID required") {
          return fail(c, 400, err.message);
        }
        return handleError(err, c);
      }
    },
  )
  // ─── POST leave / block / react / index ────────
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/chats/{chatMid}/leave",
      operationId: "leaveChat",
      summary: "グループ退室",
      description: "LINE: leaveGroup / leaveRoom",
      tags: ["chats"],
      request: { params: AccountChat },
      responses: { 200: ok("結果", { alreadyLeft: z.boolean() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      try {
        const result = await leaveChat(accountId, chatMid);
        return success(c, { alreadyLeft: result.alreadyLeft === true });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/blockContact/{mid}",
      operationId: "blockContact",
      summary: "ブロック",
      description: "LINE: blockContact",
      tags: ["contacts"],
      request: {
        params: Account.extend({ mid: param("対象 MID") }),
        query: object({ sqliteDiffSync: flag() }),
      },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const mid = c.req.param("mid");
      const { sqliteDiffSync } = c.req.valid("query");
      try {
        await blockContactMid(accountId, mid);
        if (sqliteDiffSync) {
          try {
            const { setBlockedContactMid } = await import("../../storage/blockedContactStore.js");
            await setBlockedContactMid(accountId, mid, true);
          } catch (err) {
            log.warn({ accountId, err }, "blocked-contact SQLite cache update failed");
          }
        }
        return success(c);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/unblockContact/{mid}",
      operationId: "unblockContact",
      summary: "ブロック解除",
      description: "LINE: unblockContact",
      tags: ["contacts"],
      request: {
        params: Account.extend({ mid: param("対象 MID") }),
        query: object({ sqliteDiffSync: flag() }),
      },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const mid = c.req.param("mid");
      const { sqliteDiffSync } = c.req.valid("query");
      try {
        await unblockContactMid(accountId, mid);
        if (sqliteDiffSync) {
          try {
            const { setBlockedContactMid } = await import("../../storage/blockedContactStore.js");
            await setBlockedContactMid(accountId, mid, false);
          } catch (err) {
            log.warn({ accountId, err }, "blocked-contact SQLite cache update failed");
          }
        }
        return success(c);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/getBlockedContactIds",
      operationId: "getBlockedContactIds",
      summary: "ブロックリスト取得",
      description: "キャッシュ + background キュー付き（504 回避）",
      tags: ["contacts"],
      request: { params: Account, query: object({ sqliteDiffSync: flag() }) },
      responses: {
        200: ok("ブロック済み配列", { mids: z.array(z.string()), stale: z.boolean().optional() }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { sqliteDiffSync } = c.req.valid("query");
      try {
        const mids = await getBlockedContactIds(accountId);
        if (sqliteDiffSync) {
          try {
            const { syncBlockedContactMids } = await import("../../storage/blockedContactStore.js");
            await syncBlockedContactMids(accountId, mids);
          } catch (err) {
            log.warn({ accountId, err }, "blocked-contact SQLite cache update failed");
          }
        }
        return success(c, { mids });
      } catch (err) {
        if (sqliteDiffSync) {
          try {
            const { listBlockedContactMids } = await import("../../storage/blockedContactStore.js");
            const mids = await listBlockedContactMids(accountId);
            if (mids.length) return success(c, { mids, stale: true });
          } catch (cacheErr) {
            log.warn({ accountId, err: cacheErr }, "blocked-contact SQLite fallback failed");
          }
        }
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/block-verification ─────────────
  // Beta: authoritative friend/block-list check only; no message or sticker probe.
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/block-verification",
      operationId: "verifyFriendBlockStatus",
      summary: "友だちのブロック状態確認（Beta）",
      description:
        "現在の非公式友だちとLINEのブロックリストを突合する。メッセージ/スタンプ送信による確認は行わない。body.mid指定時は1人のみ、未指定時は全員（2分間隔）。",
      tags: ["contacts"],
      request: { params: Account, body: optionalBody({ mid: optional(z.string()) }) },
      responses: {
        200: ok("ブロック状態配列", {
          results: z.array(typed<Result<typeof verifyFriendBlockStatus>[number]>()),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const results = await verifyFriendBlockStatus(accountId, body.mid);
        return success(c, { results });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/notifications ────────
  // モバイルプッシュ通知の有効/無効を切替 (TalkService_setNotificationsEnabled, type=USER)
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/setNotificationsEnabled",
      operationId: "setNotificationsEnabled",
      summary: "通知設定更新",
      tags: ["misc"],
      request: { params: Account, body: jsonBody({ enable: z.boolean() }) },
      responses: { 200: okWith<Result<typeof setNotificationsEnabled>>("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const result = await setNotificationsEnabled(accountId, body.enable);
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/createChat",
      operationId: "createChat",
      summary: "グループ作成",
      description: "LINE: createChatV2",
      tags: ["chats"],
      request: {
        params: Account,
        body: jsonBody({
          name: optional(z.string()),
          memberMids: array(z.string()),
          mode: optional(z.enum(["group", "room"])),
        }),
      },
      responses: {
        200: ok("作成結果", { chat: typed<Result<typeof createGroupChat>>() }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const chat = await createGroupChat(
          accountId,
          body.name ?? "グループ",
          body.memberMids,
          body.mode ?? "group",
        );
        return success(c, { chat });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/feature-locks",
      operationId: "getFeatureLocks",
      summary: "機能ロック状態取得",
      tags: ["misc"],
      request: { params: Account },
      responses: {
        200: ok("ロック状態", {
          locks: z.object({
            createGroupBanned: z.boolean(),
            createGroupBannedAt: z.string().nullable(),
            createGroupBannedReason: z.string().nullable(),
          }),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const locks = await getFeatureLocks(accountId);
      return success(c, {
        locks: {
          createGroupBanned: locks.createGroupBanned === true,
          createGroupBannedAt: locks.createGroupBannedAt ?? null,
          createGroupBannedReason: locks.createGroupBannedReason ?? null,
        },
      });
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/feature-locks/create-group-ban",
      operationId: "releaseCreateGroupBan",
      summary: "グループ作成禁止解除",
      description: "自己責任オプション",
      tags: ["misc"],
      request: { params: Account },
      responses: {
        200: ok("結果", {
          locks: z.object({
            createGroupBanned: z.boolean(),
            createGroupBannedAt: z.string().nullable(),
            createGroupBannedReason: z.string().nullable(),
          }),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      await unbanCreateGroup(accountId);
      const locks = await getFeatureLocks(accountId);
      return success(c, {
        locks: {
          createGroupBanned: locks.createGroupBanned === true,
          createGroupBannedAt: locks.createGroupBannedAt ?? null,
          createGroupBannedReason: locks.createGroupBannedReason ?? null,
        },
      });
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/inviteIntoChat/{chatMid}",
      operationId: "inviteIntoChat",
      summary: "グループ招待",
      description: "LINE: inviteIntoChat / inviteIntoGroup",
      tags: ["chats"],
      request: { params: AccountChat, body: jsonBody({ memberMids: array(z.string()) }) },
      responses: {
        200: ok("結果", {
          invited: z.number(),
          rejected: z.number().optional(),
          hint: z.string().optional(),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      const body = c.req.valid("json");
      // u から始まる MID のみ許可
      const valid = body.memberMids.filter((m) => m.startsWith("u"));
      if (valid.length === 0) {
        return fail(c, 400, "有効な MID (u...) がありません");
      }
      const rejected = body.memberMids.length - valid.length;
      try {
        await inviteToGroupChat(accountId, chatMid, valid);
        return success(c, {
          invited: valid.length,
          ...(rejected > 0 ? { rejected, hint: "u 以外の MID は除外されました" } : {}),
        });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/proxy",
      operationId: "getProxySettings",
      summary: "プロキシ設定取得",
      tags: ["misc"],
      request: { params: Account },
      responses: {
        200: ok("設定", { proxy: typed<ReturnType<typeof getProxyConfig>>() }),
        ...errors,
      },
    }),
    async (c) => {
      void c.req.param("accountId");
      return success(c, { proxy: getProxyConfig() });
    },
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/{accountId}/proxy",
      operationId: "setProxySettings",
      summary: "プロキシ設定更新",
      tags: ["misc"],
      request: {
        params: Account,
        body: jsonBody({ enabled: optional(z.boolean()), url: optional(z.string()) }),
      },
      responses: {
        200: ok("結果", { proxy: typed<ReturnType<typeof setProxyConfig>>() }),
        ...errors,
      },
    }),
    async (c) => {
      void c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const proxy = setProxyConfig({
          enabled: Boolean(body.enabled),
          url: body.url ?? "",
        });
        return success(c, { proxy });
      } catch (error) {
        return fail(c, 400, error instanceof Error ? error.message : "invalid proxy URL");
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/messages/{messageId}/react",
      operationId: "reactToMessage",
      summary: "リアクション送信",
      description: "Vyline 拡張。UNDO で取り消し",
      tags: ["messages"],
      request: {
        params: Account.extend({ messageId: params.messageId }),
        body: jsonBody({
          reaction: z.enum(["NICE", "LOVE", "FUN", "AMAZING", "SAD", "OMG", "UNDO"]),
        }),
      },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const messageId = c.req.param("messageId");
      const body = c.req.valid("json");
      try {
        await reactToMessage(accountId, messageId, body.reaction);
        return success(c);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Desktop: 古いメッセージは MESSAGE_NOT_FOUND / "Message too old for reaction"
        if (
          msg.includes("MESSAGE_NOT_FOUND") ||
          msg.includes("too old for reaction") ||
          msg.includes("Message too old")
        ) {
          return fail(c, 400, "このメッセージはリアクションできません（古すぎるか削除済み）", {
            code: "REACTION_TOO_OLD",
          });
        }
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/index",
      operationId: "reindexMessages",
      summary: "メッセージ索引再構築",
      description: "Vyline 拡張",
      tags: ["messages"],
      request: { params: Account },
      responses: { 200: okWith<Result<typeof runAccountIndex>>("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const result = await runAccountIndex(accountId);
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  );
