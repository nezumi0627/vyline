/**
 * api/line/backup.ts — BFF (/api/line) ルート: iOS/Android バックアップ復元・VylineBackup・認証情報・ストレージ
 *
 * api/line.ts が lineRouter にまとめる。
 */

import type * as androidBackup from "../../service/androidBackupService.js";
import type * as backup from "../../service/backupService.js";
import type * as iosBackup from "../../service/iosBackupService.js";
import type { readRecentMessageLog } from "../../storage/messageLog.js";
import type { getVylineStorageInfo } from "../../storage/vylineStorageInfo.js";
import { getClient } from "../../line/clientManager.js";
import type { CredentialHandoffBundle } from "../../storage/tokenStore.js";
import { handleError } from "./shared.js";
import { childLogger } from "../../logger.js";
import {
  Account,
  createRoute,
  createRouter,
  errors,
  fail,
  failure,
  flag,
  json,
  jsonBody,
  object,
  ok,
  okWith,
  optional,
  param,
  params,
  rawBody,
  required,
  success,
  typed,
  z,
  type Result,
} from "../openapi.js";

const log = childLogger("bff:line");

const RestoreSession = Account.extend({ sessionId: param("復元セッション ID") });
const Upload = Account.extend({ uploadId: param("分割アップロード ID") });
const MediaType = z.enum(["image", "video", "audio", "file"]);

export const backupRouter = createRouter()
  // ─── iTunes / Apple Devices: iOS バックアップ復元 ───
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/ios-backups",
      operationId: "listIosBackups",
      summary: "ローカル iOS バックアップ一覧",
      description: "Vyline 拡張。内部 backupRoot は応答から除外する",
      tags: ["backup"],
      request: { params: Account },
      responses: {
        200: ok("iOS バックアップの一覧", {
          devices:
            z.array(typed<Omit<Result<typeof iosBackup.listIosBackups>[number], "backupRoot">>()),
        }),
        ...errors,
      },
    }),
    async (c) => {
      try {
        const { listIosBackups } = await import("../../service/iosBackupService.js");
        const devices = await listIosBackups();
        return success(c, {
          devices: devices.map(({ backupRoot: _backupRoot, ...device }) => device),
        });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/restore/ios-backup",
      operationId: "startIosBackupRestore",
      summary: "iOS バックアップ復元を開始",
      tags: ["backup"],
      request: { params: Account, body: jsonBody({ udid: required(), password: required() }) },
      responses: {
        200: ok("開始した復元セッション", { sessionId: z.string() }),
        400: failure("udid または password が不足"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const body = c.req.valid("json");
        const { startIosBackupRestore } = await import("../../service/iosBackupService.js");
        const session = await startIosBackupRestore(accountId, body.udid, body.password);
        return success(c, { sessionId: session.id });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/restore/ios-backup/{sessionId}",
      operationId: "getIosBackupRestoreStatus",
      summary: "iOS バックアップ復元状態を取得",
      tags: ["backup"],
      request: { params: RestoreSession },
      responses: {
        200: ok("復元セッション", {
          session: typed<NonNullable<ReturnType<typeof iosBackup.getIosBackupSession>>>(),
        }),
        404: failure("復元セッションがない"),
        ...errors,
      },
    }),
    async (c) => {
      const { getIosBackupSession } = await import("../../service/iosBackupService.js");
      const session = getIosBackupSession(c.req.param("accountId"), c.req.param("sessionId"));
      return session ? success(c, { session }) : fail(c, 404, "復元セッションが見つかりません");
    },
  )
  // ─── Android: naver_line DB / LEINs バックアップ復元 ───
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/restore/android-backup",
      operationId: "startAndroidBackupRestore",
      summary: "Android バックアップ復元を開始",
      description:
        "raw body。X-Vyline-Backup-Name 省略時は naver_line、includeMedia=1 でメディアを含める",
      tags: ["backup"],
      request: {
        params: Account,
        headers: z.object({ "x-vyline-backup-name": z.string().default("naver_line") }),
        query: object({ includeMedia: flag("1 の場合メディアも復元") }),
        body: rawBody("application/octet-stream"),
      },
      responses: {
        200: ok("開始した復元セッション", { sessionId: z.string() }),
        400: failure("バックアップ body がない"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      if (!c.req.raw.body) {
        return fail(c, 400, "Androidバックアップファイルが必要です");
      }
      try {
        const sourceName = c.req.valid("header")["x-vyline-backup-name"];
        const { includeMedia } = c.req.valid("query");
        const { startAndroidBackupRestore } = await import("../../service/androidBackupService.js");
        const session = await startAndroidBackupRestore(
          accountId,
          sourceName,
          c.req.raw,
          includeMedia,
        );
        return success(c, { sessionId: session.id });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/restore/android-backup/chunked",
      operationId: "createAndroidBackupChunkUpload",
      summary: "Android バックアップの分割アップロードを開始",
      tags: ["backup"],
      request: {
        params: Account,
        body: jsonBody({
          sourceName: optional(z.string()).openapi({ default: "naver_line" }),
          includeMedia: optional(z.boolean()),
          expectedBytes: optional(z.coerce.number<number | string>()).openapi({
            description: "省くと 0",
          }),
        }),
      },
      responses: {
        200: okWith<Result<typeof androidBackup.createAndroidBackupChunkUpload>>(
          "開始した分割アップロード",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const body = c.req.valid("json");
        const { createAndroidBackupChunkUpload } =
          await import("../../service/androidBackupService.js");
        const upload = await createAndroidBackupChunkUpload(
          accountId,
          body.sourceName ?? "naver_line",
          body.includeMedia === true,
          Number(body.expectedBytes ?? 0),
        );
        return success(c, { ...upload });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/restore/android-backup/chunked/{uploadId}/chunks/{index}",
      operationId: "appendAndroidBackupChunk",
      summary: "Android バックアップの分割データを追加",
      tags: ["backup"],
      request: {
        params: Upload.extend({ index: param("チャンク番号") }),
        body: rawBody("application/octet-stream"),
      },
      responses: {
        200: okWith<Result<typeof androidBackup.appendAndroidBackupChunk>>("チャンク受領結果"),
        400: failure("chunk body がない"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      if (!c.req.raw.body) {
        return fail(c, 400, "chunkデータが必要です");
      }
      try {
        const { appendAndroidBackupChunk } = await import("../../service/androidBackupService.js");
        const result = await appendAndroidBackupChunk(
          accountId,
          c.req.param("uploadId"),
          Number(c.req.param("index")),
          c.req.raw,
        );
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/restore/android-backup/chunked/{uploadId}/complete",
      operationId: "completeAndroidBackupChunkUpload",
      summary: "Android バックアップの分割アップロードを完了",
      tags: ["backup"],
      request: { params: Upload },
      responses: { 200: ok("開始した復元セッション", { sessionId: z.string() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const { completeAndroidBackupChunkUpload } =
          await import("../../service/androidBackupService.js");
        const session = await completeAndroidBackupChunkUpload(accountId, c.req.param("uploadId"));
        return success(c, { sessionId: session.id });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/restore/android-backup/{sessionId}",
      operationId: "getAndroidBackupRestoreStatus",
      summary: "Android バックアップ復元状態を取得",
      tags: ["backup"],
      request: { params: RestoreSession },
      responses: {
        200: ok("復元セッション", {
          session: typed<NonNullable<ReturnType<typeof androidBackup.getAndroidBackupSession>>>(),
        }),
        404: failure("復元セッションがない"),
        ...errors,
      },
    }),
    async (c) => {
      const { getAndroidBackupSession } = await import("../../service/androidBackupService.js");
      const session = getAndroidBackupSession(c.req.param("accountId"), c.req.param("sessionId"));
      return session ? success(c, { session }) : fail(c, 404, "復元セッションが見つかりません");
    },
  )
  // ─── VylineBackup: スナップショット作成 / 一覧 / 復元 ───
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/backup/chats",
      operationId: "listBackupChats",
      summary: "バックアップ対象チャット選択用リスト",
      tags: ["backup"],
      request: { params: Account },
      responses: {
        200: ok("チャット配列", {
          data: z.array(typed<Result<typeof backup.getBackupChatList>[number]>()),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { getBackupChatList } = await import("../../service/backupService.js");
      try {
        return success(c, { data: await getBackupChatList(accountId) });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/backup/create",
      operationId: "createBackup",
      summary: "バックアップスナップショット作成",
      tags: ["backup"],
      request: {
        params: Account,
        body: jsonBody({
          chatMids: optional(z.array(z.string())),
          includeMedia: optional(z.boolean()),
        }),
      },
      responses: {
        200: ok("作成結果", { summary: typed<Result<typeof backup.createBackup>>() }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      const { createBackup } = await import("../../service/backupService.js");
      try {
        const summary = await createBackup(accountId, {
          ...(body.chatMids?.length ? { chatMids: body.chatMids } : {}),
          includeMedia: body.includeMedia === true,
        });
        return success(c, { summary });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/backup/list",
      operationId: "listBackups",
      summary: "バックアップ一覧",
      tags: ["backup"],
      request: { params: Account },
      responses: {
        200: ok("バックアップ配列", {
          data: z.array(typed<Result<typeof backup.listBackups>[number]>()),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { listBackups } = await import("../../service/backupService.js");
      try {
        return success(c, { data: await listBackups(accountId) });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/backup/restore",
      operationId: "restoreBackup",
      summary: "バックアップ復元",
      tags: ["backup"],
      request: {
        params: Account,
        body: jsonBody({
          backupId: required(),
          chatMids: optional(z.array(z.string())),
          includeMedia: optional(z.boolean()),
        }),
      },
      responses: { 200: okWith<Result<typeof backup.restoreBackup>>("復元結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      const { restoreBackup } = await import("../../service/backupService.js");
      try {
        const result = await restoreBackup(accountId, body.backupId, {
          ...(body.chatMids?.length ? { chatMids: body.chatMids } : {}),
          includeMedia: body.includeMedia === true,
        });
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/backup/{backupId}",
      operationId: "deleteBackup",
      summary: "バックアップ削除",
      tags: ["backup"],
      request: { params: Account.extend({ backupId: param("バックアップ ID") }) },
      responses: { 200: json("結果", z.object({ ok: z.boolean() })), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const backupId = c.req.param("backupId");
      const { deleteBackup } = await import("../../service/backupService.js");
      try {
        return c.json({ ok: await deleteBackup(accountId, backupId) }, 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── Credentials: encrypted handoff / channel-token lifecycle ───
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/credentials/handoff/export",
      operationId: "exportCredentialHandoff",
      summary: "認証情報を暗号化引き継ぎファイルとして書き出す",
      description:
        "通常の VylineBackup とは分離。パスフレーズは保存しない。新規作成は12文字以上・2種類以上の文字種が必要。8〜11文字の旧バンドルの読み取りは維持する。",
      tags: ["credentials"],
      request: { params: Account, body: jsonBody({ passphrase: z.string() }) },
      responses: {
        200: ok("暗号化 credential handoff bundle", { bundle: typed<CredentialHandoffBundle>() }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { passphrase } = c.req.valid("json");
      try {
        const { exportCredentialHandoff } = await import("../../storage/tokenStore.js");
        return success(c, { bundle: await exportCredentialHandoff(accountId, passphrase) });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/credentials/handoff/import",
      operationId: "importCredentialHandoff",
      summary: "暗号化認証情報を指定アカウントへ復元",
      tags: ["credentials"],
      request: {
        params: Account,
        body: jsonBody({ passphrase: z.string(), bundle: typed<CredentialHandoffBundle>() }),
      },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = c.req.valid("json");
      try {
        const { importCredentialHandoff } = await import("../../storage/tokenStore.js");
        await importCredentialHandoff(body.bundle, body.passphrase, accountId);
        return success(c);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/credentials/channel/{channelId}/reissue",
      operationId: "reissueChannelToken",
      summary: "チャネルトークンを明示的に再発行",
      description: "新しいトークン値そのものは API 応答へ返さない。",
      tags: ["credentials"],
      request: { params: Account.extend({ channelId: param("LINE Channel ID") }) },
      responses: { 200: ok("結果", { channelId: z.string(), reissued: z.boolean() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const channelId = c.req.param("channelId");
      try {
        const client = getClient(accountId);
        if (!client) return fail(c, 401, "not logged in");
        const base = client.base as typeof client.base & {
          channelTokens: { reissue(id: string, approve?: boolean): Promise<string> };
        };
        await base.channelTokens.reissue(channelId, true);
        return success(c, { channelId, reissued: true });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/log",
      operationId: "getDebugLog",
      summary: "チャット詳細ログ閲覧",
      tags: ["misc"],
      request: {
        params: Account,
        query: object({
          limit: z.string().optional().openapi({ type: "integer", default: 200, maximum: 2000 }),
        }),
      },
      responses: {
        200: ok("JSONL ログ", {
          data: z.array(typed<Result<typeof readRecentMessageLog>[number]>()),
        }),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { readRecentMessageLog } = await import("../../storage/messageLog.js");
      const limit = Math.min(Number(c.req.valid("query").limit ?? 200) || 200, 2000);
      try {
        return success(c, { data: await readRecentMessageLog(accountId, limit) });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── Vyline Storage ────────────────────────────────────────
  .openapi(
    createRoute({
      method: "get",
      path: "/vyline/storage",
      operationId: "getVylineStorageInfo",
      summary: "Vyline ストレージ情報",
      tags: ["storage"],
      responses: {
        200: json("ストレージ情報", typed<Result<typeof getVylineStorageInfo>>()),
        ...errors,
      },
    }),
    async (c) => {
      try {
        const { getVylineStorageInfo } = await import("../../storage/vylineStorageInfo.js");
        const info = await getVylineStorageInfo();
        return c.json(info, 200);
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/vyline/cache/cdn",
      operationId: "clearCdnCache",
      summary: "CDN キャッシュ削除",
      tags: ["storage"],
      responses: { 200: ok("結果", { removed: z.number() }), ...errors },
    }),
    async (c) => {
      try {
        const { clearCdnCache } = await import("../../storage/cdnAssetCache.js");
        const removed = await clearCdnCache();
        return success(c, { removed });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/vyline/cache/icons",
      operationId: "clearIconCache",
      summary: "アイコンキャッシュ削除",
      tags: ["storage"],
      responses: { 200: ok("結果", { removed: z.number() }), ...errors },
    }),
    async (c) => {
      try {
        const { clearIconCache } = await import("../../storage/cdnAssetCache.js");
        const removed = await clearIconCache();
        return success(c, { removed });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/vyline/saved-media",
      operationId: "clearSavedMedia",
      summary: "保存メディア全削除",
      tags: ["storage"],
      request: { params: Account },
      responses: { 200: ok("結果", { removed: z.number() }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const { clearMediaStorageForAccount } = await import("../../storage/mediaStorage.js");
        const removed = await clearMediaStorageForAccount(accountId);
        return success(c, { removed });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{accountId}/vyline/saved-media/{type}",
      operationId: "clearSavedMediaByType",
      summary: "種別指定で保存メディア削除",
      tags: ["storage"],
      request: { params: Account.extend({ type: MediaType }) },
      responses: { 200: ok("結果", { removed: z.number(), type: MediaType }), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const { type } = c.req.valid("param");
      try {
        const { clearMediaStorageType } = await import("../../storage/mediaStorage.js");
        const removed = await clearMediaStorageType(type, accountId);
        return success(c, { removed, type });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/vyline/saved-media/{chatMid}/{messageId}/restore",
      operationId: "restoreSavedMedia",
      summary: "保存メディアをゴミ箱から復元",
      tags: ["storage"],
      request: { params: Account.extend({ chatMid: params.chatMid, messageId: params.messageId }) },
      responses: {
        200: ok("結果", { restored: z.boolean() }),
        404: json(
          "復元対象が見つからない",
          z.object({ ok: z.literal(true), restored: z.literal(false) }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      const chatMid = c.req.param("chatMid");
      const messageId = c.req.param("messageId");
      try {
        const { restoreMediaStorage } = await import("../../storage/mediaStorage.js");
        const restored = await restoreMediaStorage(accountId, chatMid, messageId);
        return restored
          ? success(c, { restored })
          : c.json({ ok: true as const, restored: false as const }, 404);
      } catch (err) {
        return handleError(err, c);
      }
    },
  );
