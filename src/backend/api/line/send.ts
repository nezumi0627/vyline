/**
 * api/line/send.ts — BFF (/api/line) ルート: 送信・スタンプ・絵文字・メディア送信・取消・編集
 *
 * api/line.ts が lineRouter にまとめる。
 */

import { Hono } from "hono";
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
import { jsonBody, queryOf } from "../jsonBody.js";
import { handleError } from "./shared.js";

// 画面から送る値の型
type MediaItem = {
  dataBase64: string;
  mimeType?: string | undefined;
  filename?: string | undefined;
  mediaType?: "image" | "video" | "audio" | "file" | "gif" | undefined;
};
type CombinationStickerItem = {
  packageId: string;
  stickerId: string;
  x?: number;
  y?: number;
  size?: number;
};
type SendMessage = {
  chatMid: string;
  text: string;
  relatedMessageId?: string | undefined;
  contentMetadata?: Record<string, string> | undefined;
  mute?: boolean;
  allowPlain?: boolean | undefined;
};
type SendSticker = {
  chatMid: string;
  packageId: string;
  stickerId: string;
  isPremium?: boolean | undefined;
  allowPlain?: boolean | undefined;
};
type StickerPackage = { packageId: string };
type CreateCombinationSticker = {
  items: CombinationStickerItem[];
  idOfPreviousVersionOfCombinationSticker?: string;
};
type SendCombinationSticker = {
  chatMid: string;
  items: CombinationStickerItem[];
  idOfPreviousVersionOfCombinationSticker?: string;
  allowPlain?: boolean;
};
type SendEmoji = {
  chatMid: string;
  packageId: string;
  sticonId: string;
  allowPlain?: boolean | undefined;
};
type SendMedia = { chatMid: string; allowPlain?: boolean | undefined } & MediaItem;
type SendMediaBatch = { chatMid: string; items: MediaItem[]; allowPlain?: boolean | undefined };
type EditMessage = { chatMid: string; messageId: string; text: string };

export const sendRouter = new Hono()
  // ─── POST /line/:accountId/send ───────────────
  .post("/:accountId/sendMessage", jsonBody<SendMessage>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      chatMid?: string;
      text?: string;
      relatedMessageId?: string;
      contentMetadata?: Record<string, string>;
      mute?: boolean;
      allowPlain?: boolean;
    }>();

    if (!body.chatMid || !body.text) {
      return c.json({ ok: false, error: "chatMid and text required" }, 400);
    }

    try {
      const opts: {
        relatedMessageId?: string;
        contentMetadata?: Record<string, string>;
        mute?: boolean;
        allowPlain?: boolean;
      } = {};
      if (body.relatedMessageId) opts.relatedMessageId = body.relatedMessageId;
      if (body.contentMetadata) opts.contentMetadata = body.contentMetadata;
      if (body.mute) opts.mute = true;
      if (body.allowPlain) opts.allowPlain = true;
      const { message, e2ee } = await sendMessage(accountId, body.chatMid, body.text, opts);
      return c.json({ ok: true, message: message ?? undefined, e2ee });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/send-sticker ───────
  // { chatMid, packageId?, stickerId? }
  .post("/:accountId/send-sticker", jsonBody<SendSticker>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      chatMid?: string;
      packageId?: string;
      stickerId?: string;
      isPremium?: boolean;
      allowPlain?: boolean;
    }>();

    if (!body.chatMid) {
      return c.json({ ok: false, error: "chatMid required" }, 400);
    }

    try {
      const opts: {
        packageId?: string;
        stickerId?: string;
        isPremium?: boolean;
        allowPlain?: boolean;
      } = {};
      if (body.packageId) opts.packageId = body.packageId;
      if (body.stickerId) opts.stickerId = body.stickerId;
      if (body.isPremium) opts.isPremium = true;
      if (body.allowPlain) opts.allowPlain = true;
      const { message, e2ee } = await sendSticker(accountId, body.chatMid, opts);
      return c.json({ ok: true, message: message ?? undefined, e2ee });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/stickers ────────────
  // 所持スタンプ / LINE絵文字 + プレミアム状態
  .get("/:accountId/stickers", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const catalog = await fetchStickersCatalog(accountId);
      return c.json({ ok: true, ...catalog });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/combination-stickers/can-create ───────
  // { packageIds: string[] }
  .post(
    "/:accountId/canCreateCombinationSticker",
    jsonBody<{ packageIds: string[] }>(),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = await c.req.json<{ packageIds?: string[] }>();
      if (!body.packageIds?.length) {
        return c.json({ ok: false, error: "packageIds required" }, 400);
      }
      try {
        const result = await canCreateCombinationSticker(accountId, body.packageIds);
        return c.json({ ok: true, ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/combination-stickers/available ───────
  // { packageId: string }
  .post(
    "/:accountId/isStickerAvailableForCombinationSticker",
    jsonBody<StickerPackage>(),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = await c.req.json<{ packageId?: string }>();
      if (!body.packageId) {
        return c.json({ ok: false, error: "packageId required" }, 400);
      }
      try {
        const result = await isStickerAvailableForCombinationSticker(accountId, body.packageId);
        return c.json({ ok: true, ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── POST /line/:accountId/combination-stickers ───────
  // { items: [{ packageId, stickerId }], idOfPreviousVersionOfCombinationSticker? }
  .post("/:accountId/createCombinationSticker", jsonBody<CreateCombinationSticker>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      items?: Array<{
        packageId: string;
        stickerId: string;
        x?: number;
        y?: number;
        size?: number;
      }>;
      idOfPreviousVersionOfCombinationSticker?: string;
    }>();
    if (!body.items?.length) {
      return c.json({ ok: false, error: "items required" }, 400);
    }
    try {
      const result =
        body.idOfPreviousVersionOfCombinationSticker != null
          ? await createCombinationSticker(accountId, body.items, {
              idOfPreviousVersionOfCombinationSticker: body.idOfPreviousVersionOfCombinationSticker,
            })
          : await createCombinationSticker(accountId, body.items);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/send-combination-sticker ───────
  // { chatMid, items: [{ packageId, stickerId }], idOfPreviousVersionOfCombinationSticker? }
  .post("/:accountId/send-combination-sticker", jsonBody<SendCombinationSticker>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      chatMid?: string;
      items?: Array<{
        packageId: string;
        stickerId: string;
        x?: number;
        y?: number;
        size?: number;
      }>;
      idOfPreviousVersionOfCombinationSticker?: string;
      allowPlain?: boolean;
    }>();
    if (!body.chatMid) {
      return c.json({ ok: false, error: "chatMid required" }, 400);
    }
    if (!body.items?.length) {
      return c.json({ ok: false, error: "items required" }, 400);
    }
    try {
      const { message, e2ee } = await sendCombinationSticker(accountId, body.chatMid, body.items, {
        ...(body.idOfPreviousVersionOfCombinationSticker != null
          ? {
              idOfPreviousVersionOfCombinationSticker: body.idOfPreviousVersionOfCombinationSticker,
            }
          : {}),
        ...(body.allowPlain ? { allowPlain: true } : {}),
      });
      return c.json({ ok: true, message: message ?? undefined, e2ee });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/send-emoji ─────────
  // { chatMid, packageId, sticonId }
  .post("/:accountId/send-emoji", jsonBody<SendEmoji>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      chatMid?: string;
      packageId?: string;
      sticonId?: string;
      allowPlain?: boolean;
    }>();
    if (!body.chatMid || !body.packageId || !body.sticonId) {
      return c.json({ ok: false, error: "chatMid, packageId, sticonId required" }, 400);
    }
    try {
      const { e2ee } = await sendLineEmoji(accountId, body.chatMid, {
        packageId: body.packageId,
        sticonId: body.sticonId,
        ...(body.allowPlain ? { allowPlain: true } : {}),
      });
      return c.json({ ok: true, e2ee });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/send-media ─────────
  // { chatMid, dataBase64, mimeType?, filename?, mediaType? }
  .post("/:accountId/send-media", jsonBody<SendMedia>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      chatMid?: string;
      dataBase64?: string;
      mimeType?: string;
      filename?: string;
      mediaType?: "image" | "video" | "audio" | "file" | "gif";
      allowPlain?: boolean;
    }>();

    if (!body.chatMid || !body.dataBase64) {
      return c.json({ ok: false, error: "chatMid and dataBase64 required" }, 400);
    }
    if (body.dataBase64.length > MAX_MEDIA_BASE64_CHARS) {
      return c.json({ ok: false, error: "file too large" }, 413);
    }

    try {
      const opts: {
        mimeType?: string;
        filename?: string;
        mediaType?: "image" | "video" | "audio" | "file" | "gif";
        allowPlain?: boolean;
      } = {};
      if (body.mimeType) opts.mimeType = body.mimeType;
      if (body.filename) opts.filename = body.filename;
      if (body.mediaType) opts.mediaType = body.mediaType;
      if (body.allowPlain) opts.allowPlain = true;
      const { e2ee } = await sendMedia(accountId, body.chatMid, body.dataBase64, opts);
      return c.json({ ok: true, e2ee });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/send-media-batch ───────
  // { chatMid, items: [{ dataBase64, mimeType?, filename?, mediaType? }] }
  .post("/:accountId/send-media-batch", jsonBody<SendMediaBatch>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      chatMid?: string;
      items?: Array<{
        dataBase64?: string;
        mimeType?: string;
        filename?: string;
        mediaType?: "image" | "video" | "audio" | "file" | "gif";
      }>;
      allowPlain?: boolean;
    }>();

    if (!body.chatMid || !Array.isArray(body.items) || body.items.length === 0) {
      return c.json({ ok: false, error: "chatMid and items required" }, 400);
    }
    if (body.items.length > MAX_MEDIA_BATCH_ITEMS) {
      return c.json({ ok: false, error: "too many media items" }, 413);
    }

    try {
      if (body.items.some((item) => !item?.dataBase64)) {
        // 黙めて除外すると count < items.length になりクライアントが二重送信しかねない
        return c.json({ ok: false, error: "all items require dataBase64" }, 400);
      }
      const items = body.items
        .filter((item): item is NonNullable<typeof item> & { dataBase64: string } =>
          Boolean(item?.dataBase64),
        )
        .map((item) => {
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

      if (items.length === 0) {
        return c.json({ ok: false, error: "items required" }, 400);
      }

      const encodedBytes = items.reduce((sum, item) => sum + item.dataBase64.length, 0);
      if (encodedBytes > MAX_MEDIA_BATCH_BASE64_CHARS) {
        return c.json({ ok: false, error: "media batch too large" }, 413);
      }
      for (const item of items) {
        if (item.dataBase64.length > MAX_MEDIA_BASE64_CHARS) {
          return c.json({ ok: false, error: "file too large" }, 413);
        }
      }

      const { count, e2ee } = await sendMediaBatch(
        accountId,
        body.chatMid,
        items,
        body.allowPlain ? { allowPlain: true } : undefined,
      );
      return c.json({ ok: true, count, e2ee });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/unsend ─────────────
  .post("/:accountId/unsendMessage", jsonBody<{ messageId: string }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{ messageId?: string }>();

    if (!body.messageId) {
      return c.json({ ok: false, error: "messageId required" }, 400);
    }

    try {
      await unsendMessage(accountId, body.messageId);
      return c.json({ ok: true });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/restore ─────────────
  .post(
    "/:accountId/restore",
    jsonBody<{ messageId: string }>(),
    queryOf<{ chatMid: string }>(),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = await c.req.json<{ messageId?: string }>();

      if (!body.messageId) {
        return c.json({ ok: false, error: "messageId required" }, 400);
      }

      try {
        const chatMid = c.req.query("chatMid") ?? "";
        const restored = await restoreRevokedMessage(accountId, chatMid, body.messageId);
        if (!restored) {
          return c.json({ ok: false, error: "no history to restore" }, 400);
        }
        return c.json({ ok: true, text: restored.text, contentType: restored.contentType });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .delete("/:accountId/messages/:chatMid/:messageId", async (c) => {
    const { accountId, chatMid, messageId } = c.req.param();
    try {
      const result = await deleteRevokedMessage(accountId, chatMid, messageId);
      if (result === "not-found")
        return c.json({ ok: false, error: "メッセージが見つかりません" }, 404);
      if (result === "not-revoked") {
        return c.json({ ok: false, error: "取り消し済みメッセージのみ削除できます" }, 409);
      }
      return c.json({ ok: true });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/messages/:chatMid/:messageId/history ──
  .get("/:accountId/getMessageHistory/:chatMid/:messageId", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    const messageId = c.req.param("messageId");

    try {
      const history = await getMessageHistory(accountId, chatMid, messageId);
      return c.json({ ok: true, history });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/edit ───────────────
  .post("/:accountId/edit", jsonBody<EditMessage>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{ chatMid?: string; messageId?: string; text?: string }>();

    if (!body.chatMid || !body.messageId || !body.text) {
      return c.json({ ok: false, error: "chatMid, messageId and text required" }, 400);
    }

    try {
      const res = await editMessage(accountId, body.chatMid, body.messageId, body.text);
      return c.json({ ok: true, message: res.message });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/edit-notice/:chatMid ──
  .get("/:accountId/getEditNotice/:chatMid", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");

    try {
      const res = await getMessageEditNotice(accountId, chatMid);
      return c.json({ ok: true, ...res });
    } catch (err) {
      return handleError(err, c);
    }
  });
