/**
 * api/line/send.ts — BFF (/api/line) ルート: 送信・スタンプ・絵文字・メディア送信・取消・編集
 *
 * api/line.ts が lineRouter にまとめる。
 */

import {
  MAX_MEDIA_BASE64_CHARS,
  MAX_MEDIA_BATCH_BASE64_CHARS,
  MAX_MEDIA_BATCH_ITEMS,
} from "../requestLimits.js";
import { deleteRevokedMessage } from "../../storage/chatStore.js";
import {
  sendMessage,
  sendMedia,
  sendMediaBatch,
  sendSticker,
  canCreateCombinationSticker,
  createCombinationSticker,
  isStickerAvailableForCombinationSticker,
  fetchStickersCatalog,
  sendLineEmoji,
  sendCombinationSticker,
  unsendMessage,
  editMessage,
  getMessageEditNotice,
  restoreRevokedMessage,
  getMessageHistory,
} from "../../service/lineService.js";
import type { AllowPlain } from "../../service/lineService/e2ee.js";
import { handleError } from "./shared.js";
import {
  Account,
  AccountChat,
  array,
  createRoute,
  createRouter,
  errors,
  fail,
  failure,
  jsonBody,
  object,
  ok,
  okWith,
  oneOf,
  optional,
  params,
  required,
  success,
  typed,
  z,
  type Result,
} from "../openapi.js";

const Message = typed<NonNullable<Result<typeof sendMessage>["message"]>>();
const CombinationStickerItem = object({
  packageId: z.string(),
  stickerId: z.string(),
  x: optional(z.number()),
  y: optional(z.number()),
  size: optional(z.number()),
});
const allowPlain = optional(
  z.union([z.boolean(), z.literal("unsupported")]).openapi({
    description:
      "平文での送信の許可。true は理由を問わず、unsupported は相手が暗号化に非対応かサーバー側で無効なときだけ。許可が無ければ 409 を返す",
  }),
);
const mediaItem = {
  dataBase64: required().openapi({
    maxLength: MAX_MEDIA_BASE64_CHARS,
    description: "base64（最大 " + MAX_MEDIA_BASE64_CHARS.toLocaleString("en") + " 文字）",
  }),
  mimeType: optional(z.string().openapi({ example: "image/png" })),
  filename: optional(z.string()),
  mediaType: oneOf(["image", "video", "audio", "file", "gif"]),
};

export const sendRouter = createRouter()
  // ─── POST /line/:accountId/send ───────────────
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/sendMessage",
      operationId: "sendMessage",
      summary: "テキスト送信",
      description: "LINE: TalkService.sendMessage（メンションは contentMetadata.MENTION）",
      tags: ["messages"],
      request: {
        params: Account,
        body: jsonBody({
          chatMid: required(),
          text: required(),
          relatedMessageId: optional(z.string()),
          contentMetadata: optional(z.record(z.string(), z.string())),
          mute: optional(z.boolean()),
          allowPlain,
        }),
      },
      responses: {
        200: ok("送信結果", { message: Message.optional(), e2ee: z.boolean() }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");

      try {
        const opts: {
          relatedMessageId?: string;
          contentMetadata?: Record<string, string>;
          mute?: boolean;
          allowPlain?: AllowPlain;
        } = {};
        if (body.relatedMessageId) opts.relatedMessageId = body.relatedMessageId;
        if (body.contentMetadata) opts.contentMetadata = body.contentMetadata;
        if (body.mute) opts.mute = true;
        if (body.allowPlain) opts.allowPlain = body.allowPlain;
        const { message, e2ee } = await sendMessage(accountId, body.chatMid, body.text, opts);
        return success(c, { message: message ?? undefined, e2ee });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/send-sticker ───────
  // { chatMid, packageId?, stickerId? }
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/send-sticker",
      operationId: "sendSticker",
      summary: "スタンプ送信",
      description: "LINE: sendMessage (contentType STICKER)",
      tags: ["stickers"],
      request: {
        params: Account,
        body: jsonBody({
          chatMid: required(),
          packageId: optional(z.string()),
          stickerId: optional(z.string()),
          isPremium: optional(z.boolean()),
          allowPlain,
        }),
      },
      responses: { 200: ok("結果", { message: Message.optional(), e2ee: z.boolean() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");

      try {
        const opts: {
          packageId?: string;
          stickerId?: string;
          isPremium?: boolean;
          allowPlain?: AllowPlain;
        } = {};
        if (body.packageId) opts.packageId = body.packageId;
        if (body.stickerId) opts.stickerId = body.stickerId;
        if (body.isPremium) opts.isPremium = true;
        if (body.allowPlain) opts.allowPlain = body.allowPlain;
        const { message, e2ee } = await sendSticker(accountId, body.chatMid, opts);
        return success(c, { message: message ?? undefined, e2ee });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/stickers ────────────
  // 所持スタンプ / LINE絵文字 + プレミアム状態
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/stickers",
      operationId: "getOwnedStickers",
      summary: "所持スタンプ一覧",
      tags: ["stickers"],
      request: { params: Account },
      responses: {
        200: okWith<Result<typeof fetchStickersCatalog>>("スタンプパック配列"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const catalog = await fetchStickersCatalog(accountId);
        return success(c, { ...catalog });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/combination-stickers/can-create ───────
  // { packageIds: string[] }
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/canCreateCombinationSticker",
      operationId: "canCreateCombinationSticker",
      summary: "コンビネーションスタンプ作成可否",
      tags: ["stickers"],
      request: { params: Account, body: jsonBody({ packageIds: array(z.string()) }) },
      responses: { 200: okWith<Result<typeof canCreateCombinationSticker>>("可否"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const result = await canCreateCombinationSticker(accountId, body.packageIds);
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/combination-stickers/available ───────
  // { packageId: string }
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/isStickerAvailableForCombinationSticker",
      operationId: "isStickerAvailableForCombinationSticker",
      summary: "利用可能スタンプ一覧",
      tags: ["stickers"],
      request: { params: Account, body: jsonBody({ packageId: required() }) },
      responses: {
        200: okWith<Result<typeof isStickerAvailableForCombinationSticker>>("スタンプ配列"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const result = await isStickerAvailableForCombinationSticker(accountId, body.packageId);
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/combination-stickers ───────
  // { items: [{ packageId, stickerId }], idOfPreviousVersionOfCombinationSticker? }
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/createCombinationSticker",
      operationId: "createCombinationSticker",
      summary: "コンビネーションスタンプ作成",
      tags: ["stickers"],
      request: {
        params: Account,
        body: jsonBody({
          items: array(CombinationStickerItem),
          idOfPreviousVersionOfCombinationSticker: optional(z.string()),
        }),
      },
      responses: { 200: okWith<Result<typeof createCombinationSticker>>("作成結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const result =
          body.idOfPreviousVersionOfCombinationSticker != null
            ? await createCombinationSticker(accountId, body.items, {
                idOfPreviousVersionOfCombinationSticker:
                  body.idOfPreviousVersionOfCombinationSticker,
              })
            : await createCombinationSticker(accountId, body.items);
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/send-combination-sticker ───────
  // { chatMid, items: [{ packageId, stickerId }], idOfPreviousVersionOfCombinationSticker? }
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/send-combination-sticker",
      operationId: "sendCombinationSticker",
      summary: "コンビネーションスタンプ送信",
      tags: ["stickers"],
      request: {
        params: Account,
        body: jsonBody({
          chatMid: required(),
          items: array(CombinationStickerItem),
          idOfPreviousVersionOfCombinationSticker: optional(z.string()),
          allowPlain,
        }),
      },
      responses: { 200: ok("結果", { message: Message.optional(), e2ee: z.boolean() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const { message, e2ee } = await sendCombinationSticker(
          accountId,
          body.chatMid,
          body.items,
          {
            ...(body.idOfPreviousVersionOfCombinationSticker != null
              ? {
                  idOfPreviousVersionOfCombinationSticker:
                    body.idOfPreviousVersionOfCombinationSticker,
                }
              : {}),
            ...(body.allowPlain ? { allowPlain: body.allowPlain } : {}),
          },
        );
        return success(c, { message: message ?? undefined, e2ee });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/send-emoji ─────────
  // { chatMid, packageId, sticonId }
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/send-emoji",
      operationId: "sendEmoji",
      summary: "LINE 絵文字送信",
      description: "LINE: sendMessage (contentType EMOJI / productIds)",
      tags: ["stickers"],
      request: {
        params: Account,
        body: jsonBody({
          chatMid: required(),
          packageId: required(),
          sticonId: required(),
          allowPlain,
        }),
      },
      responses: {
        200: ok("結果", { e2ee: z.boolean(), messageId: z.string().optional() }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const result = await sendLineEmoji(accountId, body.chatMid, {
          packageId: body.packageId,
          sticonId: body.sticonId,
          ...(body.allowPlain ? { allowPlain: body.allowPlain } : {}),
        });
        return success(c, result);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/send-media ─────────
  // { chatMid, dataBase64, mimeType?, filename?, mediaType? }
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/send-media",
      operationId: "sendMedia",
      summary: "単体メディア送信",
      description: "LINE OBS: uploadMediaByE2EE / uploadObjectForService",
      tags: ["media"],
      request: {
        params: Account,
        body: jsonBody({ chatMid: required(), ...mediaItem, allowPlain }),
      },
      responses: {
        200: ok("結果", { e2ee: z.boolean(), messageId: z.string().optional() }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");

      if (body.dataBase64.length > MAX_MEDIA_BASE64_CHARS) {
        return fail(c, 413, "file too large");
      }

      try {
        const opts: {
          mimeType?: string;
          filename?: string;
          mediaType?: "image" | "video" | "audio" | "file" | "gif";
          allowPlain?: AllowPlain;
        } = {};
        if (body.mimeType) opts.mimeType = body.mimeType;
        if (body.filename) opts.filename = body.filename;
        if (body.mediaType) opts.mediaType = body.mediaType;
        if (body.allowPlain) opts.allowPlain = body.allowPlain;
        const result = await sendMedia(accountId, body.chatMid, body.dataBase64, opts);
        return success(c, result);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/send-media-batch ───────
  // { chatMid, items: [{ dataBase64, mimeType?, filename?, mediaType? }] }
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/send-media-batch",
      operationId: "sendMediaBatch",
      summary: "複数メディアの一括送信",
      description:
        "各アイテムは個別の IMAGE メッセージとして送信される。plain 経路では OBS /r/talk/m/reqseq 連番アップロードにより LINE サーバ側がメッセージを生成する。",
      tags: ["media"],
      request: {
        params: Account,
        body: jsonBody({
          chatMid: required(),
          items: array(object(mediaItem)).openapi({ maxItems: MAX_MEDIA_BATCH_ITEMS }),
          allowPlain,
        }),
      },
      responses: {
        200: ok("送信完了", {
          count: z.number().openapi({ description: "送信できたアイテム数" }),
          e2ee: z.boolean(),
          messageIds: z
            .array(z.string())
            .optional()
            .openapi({ description: "平文で送信したメッセージの ID" }),
        }),
        400: failure("chatMid/items 不備"),
        413: failure("ファイル超過"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");

      if (body.items.length > MAX_MEDIA_BATCH_ITEMS) {
        return fail(c, 413, "too many media items");
      }

      try {
        const items = body.items.map((item) => {
          const opts: {
            dataBase64: string;
            mimeType?: string;
            filename?: string;
            mediaType?: "image" | "video" | "audio" | "file" | "gif";
          } = { dataBase64: item.dataBase64 };
          if (item.mimeType) opts.mimeType = item.mimeType;
          if (item.filename) opts.filename = item.filename;
          if (item.mediaType) opts.mediaType = item.mediaType;
          return opts;
        });

        const encodedBytes = items.reduce((sum, item) => sum + item.dataBase64.length, 0);
        if (encodedBytes > MAX_MEDIA_BATCH_BASE64_CHARS) {
          return fail(c, 413, "media batch too large");
        }
        for (const item of items) {
          if (item.dataBase64.length > MAX_MEDIA_BASE64_CHARS) {
            return fail(c, 413, "file too large");
          }
        }

        const result = await sendMediaBatch(
          accountId,
          body.chatMid,
          items,
          body.allowPlain ? { allowPlain: body.allowPlain } : undefined,
        );
        return success(c, result);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/unsend ─────────────
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/unsendMessage",
      operationId: "unsendMessage",
      summary: "メッセージ送信取り消し",
      description: "LINE: TalkService.unsendMessage",
      tags: ["messages"],
      request: { params: Account, body: jsonBody({ messageId: required() }) },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");

      try {
        await unsendMessage(accountId, body.messageId);
        return success(c);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/restore ─────────────
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/restore",
      operationId: "restoreRevokedMessage",
      summary: "取り消されたメッセージを履歴から復元",
      description: "Vyline 拡張",
      tags: ["misc"],
      request: {
        params: Account,
        query: object({ chatMid: z.string().optional() }),
        body: jsonBody({ messageId: required() }),
      },
      responses: {
        200: ok("復元結果", { text: z.string().nullable(), contentType: z.string() }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");

      try {
        const chatMid = c.req.valid("query").chatMid ?? "";
        const restored = await restoreRevokedMessage(accountId, chatMid, body.messageId);
        if (!restored) {
          return fail(c, 400, "no history to restore");
        }
        return success(c, { text: restored.text, contentType: restored.contentType });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/messages/{chatMid}/{messageId}",
      operationId: "deleteRevokedMessage",
      summary: "取消済みメッセージをこの端末から削除",
      description: "Vyline拡張。アカウント・チャット・メッセージ単位のSQLite記録を削除する",
      tags: ["messages"],
      request: { params: Account.extend({ chatMid: params.chatMid, messageId: params.messageId }) },
      responses: {
        200: ok("結果"),
        404: failure("メッセージなし"),
        409: failure("取消済み以外"),
        ...errors,
      },
    }),
    async (c) => {
      const { accountId, chatMid, messageId } = c.req.param();
      try {
        const result = await deleteRevokedMessage(accountId, chatMid, messageId);
        if (result === "not-found") return fail(c, 404, "メッセージが見つかりません");
        if (result === "not-revoked") {
          return fail(c, 409, "取り消し済みメッセージのみ削除できます");
        }
        return success(c);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/messages/:chatMid/:messageId/history ──
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/getMessageHistory/{chatMid}/{messageId}",
      operationId: "getMessageHistory",
      summary: "単一メッセージの詳細履歴",
      description: "Vyline 拡張",
      tags: ["messages"],
      request: { params: Account.extend({ chatMid: params.chatMid, messageId: params.messageId }) },
      responses: {
        200: ok("履歴", {
          history: z
            .array(typed<NonNullable<Result<typeof getMessageHistory>>[number]>())
            .optional(),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      const messageId = c.req.param("messageId");

      try {
        const history = await getMessageHistory(accountId, chatMid, messageId);
        return success(c, { history });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/edit ───────────────
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/edit",
      operationId: "editMessage",
      summary: "メッセージ編集",
      description: "Vyline 拡張",
      tags: ["messages"],
      request: {
        params: Account,
        body: jsonBody({ chatMid: required(), messageId: required(), text: required() }),
      },
      responses: { 200: ok("結果", { message: Message }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");

      try {
        const res = await editMessage(accountId, body.chatMid, body.messageId, body.text);
        return success(c, { message: res.message });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/edit-notice/:chatMid ──
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/getEditNotice/{chatMid}",
      operationId: "getEditNotice",
      summary: "編集通知取得",
      description: "Vyline 拡張",
      tags: ["messages"],
      request: { params: AccountChat },
      responses: { 200: okWith<Result<typeof getMessageEditNotice>>("編集通知"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");

      try {
        const res = await getMessageEditNotice(accountId, chatMid);
        return success(c, { ...res });
      } catch (err) {
        return handleError(err, c);
      }
    },
  );
