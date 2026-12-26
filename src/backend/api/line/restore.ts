/**
 * api/line/restore.ts — BFF (/api/line) ルート: デスクトップ復元
 *
 * api/line.ts が lineRouter にまとめる。
 */

import type {
  restoreDesktopMessages,
  getDesktopHistoryDatabaseOptions,
} from "../../service/desktopMessagesRestore.js";
import type { getRestoreStatus, restoreFromDesktop } from "../../service/restoreDesktop.js";
import { getClient } from "../../line/clientManager.js";
import { handleError } from "./shared.js";
import { childLogger } from "../../logger.js";
import {
  Account,
  createRoute,
  createRouter,
  errors,
  fail,
  failure,
  json,
  jsonBody,
  okWith,
  success,
  typed,
  z,
  type Result,
} from "../openapi.js";

const log = childLogger("bff:line");

export const restoreRouter = createRouter()
  // ─── POST /line/:accountId/restore/desktop ────
  // Desktop 抽出鍵の再取り込み + E2EE identity 修復
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/restore/desktop",
      operationId: "restoreFromDesktop",
      summary: "LINE Desktop からの鍵 import / 復元",
      tags: ["misc"],
      request: { params: Account },
      responses: { 200: okWith<Result<typeof restoreFromDesktop>>("復元結果"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const { restoreFromDesktop } = await import("../../service/restoreDesktop.js");
        const result = await restoreFromDesktop(accountId);
        return success(c, { ...result });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  // ─── GET /line/:accountId/restore/status ──────
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/restore/status",
      operationId: "getRestoreStatus",
      summary: "復元ステータス取得",
      tags: ["misc"],
      request: { params: Account },
      responses: { 200: okWith<Result<typeof getRestoreStatus>>("ステータス"), ...errors },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      try {
        const { getRestoreStatus } = await import("../../service/restoreDesktop.js");
        const status = await getRestoreStatus(accountId);
        return success(c, { ...status });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/restore/desktop/history",
      operationId: "getDesktopHistoryOptions",
      summary: "LINE Desktop の履歴データ候補を取得",
      tags: ["misc"],
      request: { params: Account },
      responses: {
        200: okWith<Result<typeof getDesktopHistoryDatabaseOptions>>(
          "Desktop EDB/WAL のメタデータ候補",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      if (!getClient(accountId)) return fail(c, 401, "not logged in");
      if (process.platform !== "win32") {
        return success(c, { supported: false, databases: [] });
      }
      try {
        const { getDesktopHistoryDatabaseOptions } =
          await import("../../service/desktopMessagesRestore.js");
        return success(c, { ...getDesktopHistoryDatabaseOptions() });
      } catch (err) {
        return handleError(err, c);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/restore/desktop/history",
      operationId: "restoreDesktopHistory",
      summary: "LINE Desktop の履歴を差分復元",
      tags: ["misc"],
      request: {
        params: Account,
        body: jsonBody({
          databaseId: z.string().regex(/^[0-9a-f]{16}$/),
          acceptedMemoryScan: z.literal(true, "メモリ走査への明示同意が必要です"),
          confirmedSameAccount: z.literal(
            true,
            "LINE DesktopとVylineの同一アカウント確認が必要です",
          ),
        }),
      },
      responses: {
        200: json("差分復元結果", typed<Result<typeof restoreDesktopMessages>>()),
        422: failure("復元に失敗した"),
        ...errors,
      },
    }),
    async (c) => {
      const accountId = c.req.param("accountId");
      if (!getClient(accountId)) return fail(c, 401, "not logged in");
      const body = c.req.valid("json");
      try {
        const { restoreDesktopMessages } = await import("../../service/desktopMessagesRestore.js");
        return c.json(
          await restoreDesktopMessages(accountId, body.databaseId, true, body.confirmedSameAccount),
          200,
        );
      } catch (err) {
        // Decryption/SQLite exceptions may include local paths or implementation details.
        // Keep them out of the API response; the user can retry after checking the guidance.
        const { classifyDesktopHistoryRestoreFailure } =
          await import("../../service/desktopMessagesRestore.js");
        const failure = classifyDesktopHistoryRestoreFailure(err);
        log.warn({ code: failure.code, stage: failure.stage }, "Desktop history restore failed");
        return fail(c, 422, failure.message, { code: failure.code, stage: failure.stage });
      }
    },
  );
// kind=route のみ route 返却。start/end/status は /call/start 等。
