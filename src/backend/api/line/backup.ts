/**
 * api/line/backup.ts — BFF (/api/line) ルート: iOS/Android バックアップ復元・VylineBackup・認証情報・ストレージ
 *
 * api/line.ts が lineRouter にまとめる。
 */

import { Hono } from "hono";
import { getClient } from "../../line/clientManager.js";
import type { CredentialHandoffBundle } from "../../storage/tokenStore.js";
import { jsonBody, queryOf } from "../jsonBody.js";
import { handleError } from "./shared.js";
import { childLogger } from "../../logger.js";

const log = childLogger("bff:line");

// 画面から送る値の型
type AndroidUpload = { sourceName: string; includeMedia: boolean; expectedBytes: number };
type BackupTarget = { chatMids?: string[]; includeMedia?: boolean };
type IosRestore = { udid: string; password: string };
type BackupRestore = BackupTarget & { backupId: string };

export const backupRouter = new Hono()
  // ─── iTunes / Apple Devices: iOS バックアップ復元 ───
  .get("/:accountId/ios-backups", async (c) => {
    try {
      const { listIosBackups } = await import("../../service/iosBackupService.js");
      const devices = await listIosBackups();
      return c.json({
        ok: true,
        devices: devices.map(({ backupRoot: _backupRoot, ...device }) => device),
      });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/restore/ios-backup", jsonBody<IosRestore>(), async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const body = await c.req.json<{ udid?: string; password?: string }>();
      if (!body.udid || !body.password) {
        return c.json({ ok: false, error: "udid と password が必要です" }, 400);
      }
      const { startIosBackupRestore } = await import("../../service/iosBackupService.js");
      const session = await startIosBackupRestore(accountId, body.udid, body.password);
      return c.json({ ok: true, sessionId: session.id });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/restore/ios-backup/:sessionId", async (c) => {
    const { getIosBackupSession } = await import("../../service/iosBackupService.js");
    const session = getIosBackupSession(c.req.param("accountId"), c.req.param("sessionId"));
    return session
      ? c.json({ ok: true, session })
      : c.json({ ok: false, error: "復元セッションが見つかりません" }, 404);
  })
  // ─── Android: naver_line DB / LEINs バックアップ復元 ───
  .post("/:accountId/restore/android-backup", async (c) => {
    const accountId = c.req.param("accountId");
    if (!c.req.raw.body) {
      return c.json({ ok: false, error: "Androidバックアップファイルが必要です" }, 400);
    }
    try {
      const sourceName = c.req.header("X-Vyline-Backup-Name") ?? "naver_line";
      const includeMedia = c.req.query("includeMedia") === "1";
      const { startAndroidBackupRestore } = await import("../../service/androidBackupService.js");
      const session = await startAndroidBackupRestore(
        accountId,
        sourceName,
        c.req.raw,
        includeMedia,
      );
      return c.json({ ok: true, sessionId: session.id });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/restore/android-backup/chunked", jsonBody<AndroidUpload>(), async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const body = await c.req.json<{
        sourceName?: string;
        includeMedia?: boolean;
        expectedBytes?: number;
      }>();
      const { createAndroidBackupChunkUpload } =
        await import("../../service/androidBackupService.js");
      const upload = await createAndroidBackupChunkUpload(
        accountId,
        body.sourceName ?? "naver_line",
        body.includeMedia === true,
        Number(body.expectedBytes ?? 0),
      );
      return c.json({ ok: true, ...upload });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/restore/android-backup/chunked/:uploadId/chunks/:index", async (c) => {
    const accountId = c.req.param("accountId");
    if (!c.req.raw.body) {
      return c.json({ ok: false, error: "chunkデータが必要です" }, 400);
    }
    try {
      const { appendAndroidBackupChunk } = await import("../../service/androidBackupService.js");
      const result = await appendAndroidBackupChunk(
        accountId,
        c.req.param("uploadId"),
        Number(c.req.param("index")),
        c.req.raw,
      );
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/restore/android-backup/chunked/:uploadId/complete", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const { completeAndroidBackupChunkUpload } =
        await import("../../service/androidBackupService.js");
      const session = await completeAndroidBackupChunkUpload(accountId, c.req.param("uploadId"));
      return c.json({ ok: true, sessionId: session.id });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/restore/android-backup/:sessionId", async (c) => {
    const { getAndroidBackupSession } = await import("../../service/androidBackupService.js");
    const session = getAndroidBackupSession(c.req.param("accountId"), c.req.param("sessionId"));
    return session
      ? c.json({ ok: true, session })
      : c.json({ ok: false, error: "復元セッションが見つかりません" }, 404);
  })
  // ─── VylineBackup: スナップショット作成 / 一覧 / 復元 ───
  .get("/:accountId/backup/chats", async (c) => {
    const accountId = c.req.param("accountId");
    const { getBackupChatList } = await import("../../service/backupService.js");
    try {
      return c.json({ ok: true, data: await getBackupChatList(accountId) });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/backup/create", jsonBody<BackupTarget>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{ chatMids?: string[]; includeMedia?: boolean }>();
    const { createBackup } = await import("../../service/backupService.js");
    try {
      const summary = await createBackup(accountId, {
        ...(body.chatMids?.length ? { chatMids: body.chatMids } : {}),
        includeMedia: body.includeMedia === true,
      });
      return c.json({ ok: true, summary });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/backup/list", async (c) => {
    const accountId = c.req.param("accountId");
    const { listBackups } = await import("../../service/backupService.js");
    try {
      return c.json({ ok: true, data: await listBackups(accountId) });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/backup/restore", jsonBody<BackupRestore>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      backupId: string;
      chatMids?: string[];
      includeMedia?: boolean;
    }>();
    const { restoreBackup } = await import("../../service/backupService.js");
    try {
      const result = await restoreBackup(accountId, body.backupId, {
        ...(body.chatMids?.length ? { chatMids: body.chatMids } : {}),
        includeMedia: body.includeMedia === true,
      });
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/:accountId/backup/:backupId", async (c) => {
    const accountId = c.req.param("accountId");
    const backupId = c.req.param("backupId");
    const { deleteBackup } = await import("../../service/backupService.js");
    try {
      return c.json({ ok: await deleteBackup(accountId, backupId) });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── Credentials: encrypted handoff / channel-token lifecycle ───
  .post("/:accountId/credentials/handoff/export", async (c) => {
    const accountId = c.req.param("accountId");
    const { passphrase } = await c.req.json<{ passphrase: string }>();
    try {
      const { exportCredentialHandoff } = await import("../../storage/tokenStore.js");
      return c.json({ ok: true, bundle: await exportCredentialHandoff(accountId, passphrase) });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/credentials/handoff/import", async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{
      passphrase: string;
      bundle: CredentialHandoffBundle;
    }>();
    try {
      const { importCredentialHandoff } = await import("../../storage/tokenStore.js");
      await importCredentialHandoff(body.bundle, body.passphrase, accountId);
      return c.json({ ok: true });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/credentials/channel/:channelId/reissue", async (c) => {
    const accountId = c.req.param("accountId");
    const channelId = c.req.param("channelId");
    try {
      const client = getClient(accountId);
      if (!client) return c.json({ ok: false, error: "not logged in" }, 401);
      const base = client.base as typeof client.base & {
        channelTokens: { reissue(id: string, approve?: boolean): Promise<string> };
      };
      await base.channelTokens.reissue(channelId, true);
      return c.json({ ok: true, channelId, reissued: true });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/log", queryOf<{ limit?: string }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const { readRecentMessageLog } = await import("../../storage/messageLog.js");
    const limit = Math.min(Number(c.req.query("limit") ?? 200) || 200, 2000);
    try {
      return c.json({ ok: true, data: await readRecentMessageLog(accountId, limit) });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── Vyline Storage ────────────────────────────────────────
  .get("/vyline/storage", async (c) => {
    try {
      const { getVylineStorageInfo } = await import("../../storage/vylineStorageInfo.js");
      const info = await getVylineStorageInfo();
      return c.json(info);
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/vyline/cache/cdn", async (c) => {
    try {
      const { clearCdnCache } = await import("../../storage/cdnAssetCache.js");
      const removed = await clearCdnCache();
      return c.json({ ok: true, removed });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/vyline/cache/icons", async (c) => {
    try {
      const { clearIconCache } = await import("../../storage/cdnAssetCache.js");
      const removed = await clearIconCache();
      return c.json({ ok: true, removed });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/:accountId/vyline/saved-media", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const { clearMediaStorageForAccount } = await import("../../storage/mediaStorage.js");
      const removed = await clearMediaStorageForAccount(accountId);
      return c.json({ ok: true, removed });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .delete("/:accountId/vyline/saved-media/:type", async (c) => {
    const accountId = c.req.param("accountId");
    const type = c.req.param("type");
    const validTypes = new Set(["image", "video", "audio", "file"]);
    if (!validTypes.has(type)) {
      return c.json({ ok: false, error: "invalid media type" }, 400);
    }
    try {
      const { clearMediaStorageType } = await import("../../storage/mediaStorage.js");
      const removed = await clearMediaStorageType(
        type as "image" | "video" | "audio" | "file",
        accountId,
      );
      return c.json({ ok: true, removed, type });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/vyline/saved-media/:chatMid/:messageId/restore", async (c) => {
    const accountId = c.req.param("accountId");
    const chatMid = c.req.param("chatMid");
    const messageId = c.req.param("messageId");
    try {
      const { restoreMediaStorage } = await import("../../storage/mediaStorage.js");
      const restored = await restoreMediaStorage(accountId, chatMid, messageId);
      return c.json({ ok: true, restored }, restored ? 200 : 404);
    } catch (err) {
      return handleError(err, c);
    }
  });
