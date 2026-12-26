/**
 * api/line/profile.ts — BFF (/api/line) ルート: プロフィール・キャッシュ・メンバー・共通グループ
 *
 * api/line.ts が lineRouter にまとめる。
 */

import { Hono } from "hono";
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
import { jsonBody, queryOf } from "../jsonBody.js";
import { handleError } from "./shared.js";

// 画面から送る値の型
type ProfileAttributes = {
  displayName?: string;
  statusMessage?: string;
  phoneticName?: string;
  musicProfile?: string;
};
type CommonGroupsQuery = { exclude?: string | undefined };

export const profileRouter = new Hono()
  // ─── PATCH /line/:accountId/profile ───────────
  // Desktop: TalkService_updateProfileAttributes
  .patch("/:accountId/updateProfileAttributes", jsonBody<ProfileAttributes>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      displayName?: string;
      statusMessage?: string;
      phoneticName?: string;
      musicProfile?: string;
      allowSearchByUserid?: boolean;
      allowSearchByEmail?: boolean;
      hiddenFromList?: boolean;
    }>();
    try {
      const profile = await updateMyProfile(accountId, body);
      return c.json({ ok: true, profile });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/vyline/cache ───────────
  // Vyline ブランドのプロフィール/グループキャッシュ一括
  .get("/:accountId/vyline/cache", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const cache = await loadVylineProfileCache(accountId);
      return c.json({ ok: true, ...cache });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── DELETE /line/:accountId/vyline/cache ─────────
  // 再取得可能な CDN / アイコンキャッシュだけを削除する。
  // 送信済みメディアは /saved-media で明示的に削除する。
  .delete("/:accountId/vyline/cache", async (c) => {
    try {
      const [{ clearCdnCache }, { clearIconCache }] = await Promise.all([
        import("../../storage/cdnAssetCache.js"),
        import("../../storage/cdnAssetCache.js"),
      ]);
      const [cdnRemoved, iconRemoved] = await Promise.all([clearCdnCache(), clearIconCache()]);
      const removed = cdnRemoved + iconRemoved;
      return c.json({ ok: true, removed });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/vyline/warm ───────────
  // { mids: string[] } — プロフィールをバッチ温める
  .post("/:accountId/vyline/warm", jsonBody<{ mids: string[] }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{ mids?: string[] }>();
    const mids = Array.isArray(body.mids) ? body.mids.slice(0, 200) : [];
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
      return c.json({ ok: true, profiles, count: map.size });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/chats/:chatMid/members
  .get("/:accountId/getChatMembers/:chatMid", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    try {
      const result = await fetchChatMembersDetailed(accountId, chatMid);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/profile/image ──────
  .post("/:accountId/profile/image", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const bytes = await readLimitedBytes(c, MAX_RAW_MEDIA_BYTES);
      if (!bytes) return c.json({ ok: false, error: "file too large" }, 413);
      const buf = bytes;
      if (buf.byteLength === 0) {
        return c.json({ ok: false, error: "empty body" }, 400);
      }
      const mime = c.req.header("content-type") ?? "image/jpeg";
      const result = await updateMyProfileImage(accountId, buf, mime);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── POST /line/:accountId/profile/background ─
  .post("/:accountId/profile/background", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const bytes = await readLimitedBytes(c, MAX_RAW_MEDIA_BYTES);
      if (!bytes) return c.json({ ok: false, error: "file too large" }, 413);
      const buf = bytes;
      if (buf.byteLength === 0) {
        return c.json({ ok: false, error: "empty body" }, 400);
      }
      const mime = c.req.header("content-type") ?? "image/jpeg";
      const result = await updateMyProfileBackground(accountId, buf, mime);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/common-groups/:targetMid ─
  // 共通のグループ（VylineCache 一括読み・RPC なし）
  .get("/:accountId/getCommonGroupIds/:targetMid", queryOf<CommonGroupsQuery>(), async (c) => {
    const accountId = c.req.param("accountId");
    const targetMid = c.req.param("targetMid");
    const exclude = c.req.query("exclude");
    try {
      const groups = await getCommonGroupsForUser(
        accountId,
        targetMid,
        exclude ? { excludeChatMid: exclude } : undefined,
      );
      return c.json({ ok: true, groups });
    } catch (err) {
      return handleError(err, c);
    }
  });
