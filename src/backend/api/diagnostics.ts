import {
  configureDiagnostics,
  clearDiagnostics,
  diagnosticsStatus,
  exportDiagnostics,
  listDiagnostics,
} from "../service/diagnosticsService.js";
import { buildIssuePreview } from "../service/issueReportService.js";
import {
  AccountMid,
  createRoute,
  createRouter,
  errors,
  integer,
  jsonBody,
  object,
  ok,
  optional,
  optionalBody,
  success,
  typed,
  z,
  type Result,
} from "./openapi.js";

export const diagnosticsRouter = createRouter()
  .openapi(
    createRoute({
      method: "get",
      path: "/{mid}/export",
      operationId: "exportDiagnostics",
      summary: "診断記録を書き出す",
      tags: ["diagnostics"],
      request: { params: AccountMid },
      responses: { 200: ok("診断記録 (JSON の文字列)", { content: z.string() }), ...errors },
    }),
    async (c) => {
      return success(c, { content: await exportDiagnostics(c.req.valid("param").mid) });
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{mid}/status",
      operationId: "getDiagnosticsStatus",
      summary: "診断記録の設定と件数を取得",
      tags: ["diagnostics"],
      request: { params: AccountMid },
      responses: {
        200: ok("設定と件数", { status: typed<Result<typeof diagnosticsStatus>>() }),
        ...errors,
      },
    }),
    async (c) => {
      return success(c, { status: await diagnosticsStatus(c.req.valid("param").mid) });
    },
  )
  .openapi(
    createRoute({
      method: "patch",
      path: "/{mid}/status",
      operationId: "configureDiagnostics",
      summary: "診断記録の設定を変更",
      description: "送った項目だけを変える。",
      tags: ["diagnostics"],
      request: {
        params: AccountMid,
        body: jsonBody({
          enabled: optional(z.boolean()),
          allowAutoShare: optional(z.boolean()),
          retentionDays: optional(z.number().openapi({ description: "残す日数。1〜30 に丸める" })),
          level: optional(z.enum(["error", "warn", "info", "debug"])),
        }),
      },
      responses: {
        200: ok("変更後の設定と件数", { status: typed<Result<typeof diagnosticsStatus>>() }),
        ...errors,
      },
    }),
    async (c) => {
      const { enabled, allowAutoShare, retentionDays, level } = c.req.valid("json");
      return success(c, {
        status: await configureDiagnostics(c.req.valid("param").mid, {
          ...(enabled !== undefined && { enabled }),
          ...(allowAutoShare !== undefined && { allowAutoShare }),
          ...(retentionDays !== undefined && { retentionDays }),
          ...(level && { level }),
        }),
      });
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{mid}/issue-preview",
      operationId: "previewIssueReport",
      summary: "不具合報告の下書きを作る",
      tags: ["diagnostics"],
      request: {
        params: AccountMid,
        body: optionalBody({
          summary: optional(z.string()),
          reproduction: optional(z.string()),
          expected: optional(z.string()),
          actual: optional(z.string()),
        }),
      },
      responses: {
        200: ok("下書き", { preview: typed<Result<typeof buildIssuePreview>>() }),
        ...errors,
      },
    }),
    async (c) => {
      const body = c.req.valid("json");
      return success(c, { preview: await buildIssuePreview(c.req.valid("param").mid, body) });
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{mid}",
      operationId: "listDiagnostics",
      summary: "診断記録の一覧",
      tags: ["diagnostics"],
      request: { params: AccountMid, query: object({ limit: integer(200, "件数 (1〜1000)") }) },
      responses: { 200: ok("診断記録", { entries: z.array(z.unknown()) }), ...errors },
    }),
    async (c) => {
      return success(c, {
        entries: await listDiagnostics(c.req.valid("param").mid, c.req.valid("query").limit),
      });
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{mid}",
      operationId: "clearDiagnostics",
      summary: "診断記録を消す",
      tags: ["diagnostics"],
      request: { params: AccountMid },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      await clearDiagnostics(c.req.valid("param").mid);
      return success(c);
    },
  );
