/**
 * api/line/restore.ts — BFF (/api/line) ルート: デスクトップ復元
 *
 * api/line.ts が lineRouter にまとめる。
 */

import { Hono } from "hono";
import { getClient } from "../../line/clientManager.js";
import { jsonBody } from "../jsonBody.js";
import { handleError } from "./shared.js";
import { childLogger } from "../../logger.js";

const log = childLogger("bff:line");

// 画面から送る値の型
type DesktopHistory = {
  databaseId: string;
  acceptedMemoryScan: boolean;
  confirmedSameAccount: boolean;
};

export const restoreRouter = new Hono()
  // ─── POST /line/:accountId/restore/desktop ────
  // Desktop 抽出鍵の再取り込み + E2EE identity 修復
  .post("/:accountId/restore/desktop", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const { restoreFromDesktop } = await import("../../service/restoreDesktop.js");
      const result = await restoreFromDesktop(accountId);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(err, c);
    }
  })
  // ─── GET /line/:accountId/restore/status ──────
  .get("/:accountId/restore/status", async (c) => {
    const accountId = c.req.param("accountId");
    try {
      const { getRestoreStatus } = await import("../../service/restoreDesktop.js");
      const status = await getRestoreStatus(accountId);
      return c.json({ ok: true, ...status });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .get("/:accountId/restore/desktop/history", async (c) => {
    const accountId = c.req.param("accountId");
    if (!getClient(accountId)) return c.json({ ok: false, error: "not logged in" }, 401);
    if (process.platform !== "win32") {
      return c.json({ ok: true, supported: false, databases: [] });
    }
    try {
      const { getDesktopHistoryDatabaseOptions } =
        await import("../../service/desktopMessagesRestore.js");
      return c.json({ ok: true, ...getDesktopHistoryDatabaseOptions() });
    } catch (err) {
      return handleError(err, c);
    }
  })
  .post("/:accountId/restore/desktop/history", jsonBody<DesktopHistory>(), async (c) => {
    const accountId = c.req.param("accountId");
    if (!getClient(accountId)) return c.json({ ok: false, error: "not logged in" }, 401);
    const body = await c.req.json<{
      databaseId?: unknown;
      acceptedMemoryScan?: unknown;
      confirmedSameAccount?: unknown;
    }>();
    if (typeof body.databaseId !== "string" || !/^[0-9a-f]{16}$/.test(body.databaseId)) {
      return c.json({ ok: false, error: "databaseId is invalid" }, 400);
    }
    if (body.acceptedMemoryScan !== true) {
      return c.json({ ok: false, error: "メモリ走査への明示同意が必要です" }, 400);
    }
    if (body.confirmedSameAccount !== true) {
      return c.json(
        { ok: false, error: "LINE DesktopとVylineの同一アカウント確認が必要です" },
        400,
      );
    }
    try {
      const { restoreDesktopMessages } = await import("../../service/desktopMessagesRestore.js");
      return c.json(
        await restoreDesktopMessages(accountId, body.databaseId, true, body.confirmedSameAccount),
      );
    } catch (err) {
      // Decryption/SQLite exceptions may include local paths or implementation details.
      // Keep them out of the API response; the user can retry after checking the guidance.
      const { classifyDesktopHistoryRestoreFailure } =
        await import("../../service/desktopMessagesRestore.js");
      const failure = classifyDesktopHistoryRestoreFailure(err);
      log.warn({ code: failure.code, stage: failure.stage }, "Desktop history restore failed");
      return c.json(
        { ok: false, code: failure.code, stage: failure.stage, error: failure.message },
        422,
      );
    }
  });
// kind=route のみ route 返却。start/end/status は /call/start 等。
