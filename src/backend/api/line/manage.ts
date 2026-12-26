/**
 * api/line/manage.ts — BFF (/api/line) ルート: チャット設定・連絡先・ブロック・リアクション・作成・招待・プロキシ
 *
 * api/line.ts が lineRouter にまとめる。
 */

import { Hono } from "hono";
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
import { jsonBody, queryOf } from "../jsonBody.js";
import { handleError } from "./shared.js";
import { childLogger } from "../../logger.js";

const log = childLogger("bff:line");

// 画面から送る値の型
type ChatName = { name: string };
type GroupSetting = { notificationDisabled: boolean } | { preventedJoinByTicket: boolean };
type ContactName = { displayNameOverride: string | null };
type BlockSync = { sqliteDiffSync?: "1" | undefined };
type NewChat = { name: string; memberMids: string[]; mode?: "group" | "room" };
type Invite = { memberMids: string[] };
type Proxy = { enabled: boolean; url: string };
type Reaction = { reaction: "NICE" | "LOVE" | "FUN" | "AMAZING" | "SAD" | "OMG" | "UNDO" };

export const manageRouter = new Hono()
  // ─── PATCH /line/:accountId/chats/:chatMid ────
  // Desktop: TalkService_updateChat (NAME)
  .patch("/:accountId/chats/:chatMid", jsonBody<ChatName>(), async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    const body = await c.req.json<{ name?: string }>();
    if (!body.name || !body.name.trim()) {
      return c.json({ ok: false, error: "name required" }, 400);
    }
    try {
      await updateChatName(accountId, chatMid, body.name.trim());
      return c.json({ ok: true });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/chats/:chatMid/chatbar ────
  // 公式アカウントのチャットバー（リッチメニュー）取得。
  // chatMid は直接トークの相手 MID（公式アカウントの buddyMid）。
  // 取得失敗時は chatBar: null を返すベストエフォート（トーク自体は開ける）。
  .get("/:accountId/chats/:chatMid/chatbar", async (c) => {
    const { accountId, chatMid } = c.req.param();
    try {
      const client = requireClient(accountId);
      const result = await fetchBuddyChatBar(client, chatMid);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .patch("/:accountId/chats/:chatMid/settings", jsonBody<GroupSetting>(), async (c) => {
    const { accountId, chatMid } = c.req.param();
    const body = await c.req.json<{
      notificationDisabled?: boolean;
      preventedJoinByTicket?: boolean;
    }>();
    try {
      if (typeof body.notificationDisabled === "boolean") {
        await updateGroupNotifications(accountId, chatMid, body.notificationDisabled);
      } else if (typeof body.preventedJoinByTicket === "boolean") {
        await updateGroupJoinTicket(accountId, chatMid, body.preventedJoinByTicket);
      } else {
        return c.json({ ok: false, error: "group setting required" }, 400);
      }
      return c.json({ ok: true });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/chats/:chatMid/picture
  .post("/:accountId/chats/:chatMid/picture", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    try {
      const bytes = await readLimitedBytes(c, MAX_RAW_MEDIA_BYTES);
      if (!bytes) return c.json({ ok: false, error: "file too large" }, 413);
      const buf = bytes;
      if (buf.byteLength === 0) {
        return c.json({ ok: false, error: "empty body" }, 400);
      }
      const mime = c.req.header("content-type") ?? "image/jpeg";
      const result = await updateChatPicture(accountId, chatMid, buf, mime);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── PATCH /line/:accountId/contacts/:mid ─────
  // Desktop: TalkService_updateContactSetting (display name override)
  .patch("/:accountId/updateContactSetting/:mid", jsonBody<ContactName>(), async (c) => {
    const accountId = c.req.param("accountId");
    const mid = c.req.param("mid");
    const body = await c.req.json<{ displayNameOverride?: string | null }>();
    try {
      await renameContact(accountId, {
        mid,
        displayNameOverride:
          body.displayNameOverride === undefined ? null : body.displayNameOverride,
      });
      return c.json({ ok: true });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/:accountId/contacts/:mid", async (c) => {
    const { accountId, mid } = c.req.param();
    try {
      await deleteContactMid(accountId, mid);
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof Error && err.message === "user MID required") {
        return c.json({ ok: false, error: err.message }, 400);
      }
      return handleError(err, c);
    }
  })
  // ─── POST leave / block / react / index ────────
  .post("/:accountId/chats/:chatMid/leave", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    try {
      const result = await leaveChat(accountId, chatMid);
      return c.json({ ok: true, alreadyLeft: result.alreadyLeft === true });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/blockContact/:mid", queryOf<BlockSync>(), async (c) => {
    const accountId = c.req.param("accountId");
    const mid = c.req.param("mid");
    const sqliteDiffSync = c.req.query("sqliteDiffSync") === "1";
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
      return c.json({ ok: true });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/:accountId/unblockContact/:mid", queryOf<BlockSync>(), async (c) => {
    const accountId = c.req.param("accountId");
    const mid = c.req.param("mid");
    const sqliteDiffSync = c.req.query("sqliteDiffSync") === "1";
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
      return c.json({ ok: true });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/getBlockedContactIds", queryOf<BlockSync>(), async (c) => {
    const accountId = c.req.param("accountId");
    const sqliteDiffSync = c.req.query("sqliteDiffSync") === "1";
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
      return c.json({ ok: true, mids });
    } catch (err) {
      if (sqliteDiffSync) {
        try {
          const { listBlockedContactMids } = await import("../../storage/blockedContactStore.js");
          const mids = await listBlockedContactMids(accountId);
          if (mids.length) return c.json({ ok: true, mids, stale: true });
        } catch (cacheErr) {
          log.warn({ accountId, err: cacheErr }, "blocked-contact SQLite fallback failed");
        }
      }
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/block-verification ─────────────
  // Beta: authoritative friend/block-list check only; no message or sticker probe.
  .post("/:accountId/block-verification", jsonBody<{ mid?: string }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body: { mid?: string } = await c.req.json<{ mid?: string }>().catch(() => ({}));
    try {
      const results = await verifyFriendBlockStatus(accountId, body.mid);
      return c.json({ ok: true, results });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/notifications ────────
  // モバイルプッシュ通知の有効/無効を切替 (TalkService_setNotificationsEnabled, type=USER)
  .post("/:accountId/setNotificationsEnabled", jsonBody<{ enable: boolean }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{ enable?: boolean }>();
    if (body.enable === undefined) {
      return c.json({ ok: false, error: "enable required" }, 400);
    }
    try {
      const result = await setNotificationsEnabled(accountId, body.enable);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/createChat", jsonBody<NewChat>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      name?: string;
      memberMids?: string[];
      mode?: "group" | "room";
    }>();
    if (!body.memberMids?.length) {
      return c.json({ ok: false, error: "memberMids required" }, 400);
    }
    try {
      const chat = await createGroupChat(
        accountId,
        body.name ?? "グループ",
        body.memberMids,
        body.mode ?? "group",
      );
      return c.json({ ok: true, chat });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/feature-locks", async (c) => {
    const accountId = c.req.param("accountId");
    const locks = await getFeatureLocks(accountId);
    return c.json({
      ok: true,
      locks: {
        createGroupBanned: locks.createGroupBanned === true,
        createGroupBannedAt: locks.createGroupBannedAt ?? null,
        createGroupBannedReason: locks.createGroupBannedReason ?? null,
      },
    });
  })
  .delete("/:accountId/feature-locks/create-group-ban", async (c) => {
    const accountId = c.req.param("accountId");
    await unbanCreateGroup(accountId);
    const locks = await getFeatureLocks(accountId);
    return c.json({
      ok: true,
      locks: {
        createGroupBanned: locks.createGroupBanned === true,
        createGroupBannedAt: locks.createGroupBannedAt ?? null,
        createGroupBannedReason: locks.createGroupBannedReason ?? null,
      },
    });
  })
  .post("/:accountId/inviteIntoChat/:chatMid", jsonBody<Invite>(), async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    const body = await c.req.json<{ memberMids?: string[] }>();
    if (!body.memberMids?.length) {
      return c.json({ ok: false, error: "memberMids required" }, 400);
    }
    // u から始まる MID のみ許可
    const valid = body.memberMids.filter((m) => m.startsWith("u"));
    if (valid.length === 0) {
      return c.json({ ok: false, error: "有効な MID (u...) がありません" }, 400);
    }
    const rejected = body.memberMids.length - valid.length;
    try {
      await inviteToGroupChat(accountId, chatMid, valid);
      return c.json({
        ok: true,
        invited: valid.length,
        ...(rejected > 0 ? { rejected, hint: "u 以外の MID は除外されました" } : {}),
      });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/proxy", async (c) => {
    void c.req.param("accountId");
    return c.json({ ok: true, proxy: getProxyConfig() });
  })
  .put("/:accountId/proxy", jsonBody<Proxy>(), async (c) => {
    void c.req.param("accountId");
    const body = await c.req.json<{ enabled?: boolean; url?: string }>();
    try {
      const proxy = setProxyConfig({
        enabled: Boolean(body.enabled),
        url: body.url ?? "",
      });
      return c.json({ ok: true, proxy });
    } catch (error) {
      return c.json(
        { ok: false, error: error instanceof Error ? error.message : "invalid proxy URL" },
        400,
      );
    }
  })
  .post("/:accountId/messages/:messageId/react", jsonBody<Reaction>(), async (c) => {
    const accountId = c.req.param("accountId");
    const messageId = c.req.param("messageId");
    const body = await c.req.json<{
      reaction?: "NICE" | "LOVE" | "FUN" | "AMAZING" | "SAD" | "OMG" | "UNDO";
    }>();
    if (!body.reaction) return c.json({ ok: false, error: "reaction required" }, 400);
    try {
      await reactToMessage(accountId, messageId, body.reaction);
      return c.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Desktop: 古いメッセージは MESSAGE_NOT_FOUND / "Message too old for reaction"
      if (
        msg.includes("MESSAGE_NOT_FOUND") ||
        msg.includes("too old for reaction") ||
        msg.includes("Message too old")
      ) {
        return c.json(
          {
            ok: false,
            error: "このメッセージはリアクションできません（古すぎるか削除済み）",
            code: "REACTION_TOO_OLD",
          },
          400,
        );
      }
      return handleError(err, c);
    }
  })
  .post("/:accountId/index", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const result = await runAccountIndex(accountId);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(err, c);
    }
  });
