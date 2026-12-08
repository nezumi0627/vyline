import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { matchedRoutes } from "hono/route";
import { appendDiagnostic } from "./diagnosticsService.js";

/** Records metadata only. Never inspect request/response bodies or raw URLs. */
export function requestDiagnostics(
  resolveMid: (c: Context) => string | undefined,
): MiddlewareHandler {
  return async (c, next) => {
    const start = performance.now();
    // Hono v5 では下流で throw されると next() が reject するため、例外を捕まえて
    // 記録してから再 throw しないと、エラー応答が診断に残らない。
    let thrown: unknown;
    try {
      await next();
    } catch (err) {
      thrown = err;
    }
    const status = thrown ? (thrown instanceof HTTPException ? thrown.status : 500) : c.res.status;
    const mid = resolveMid(c);
    // Hono v5 の routePath(c) は実行中ミドルウェア自身のパターンを返すため、
    // 一致したルートから実際に処理したハンドラーのパターンを取る。末尾の
    // SPA フォールバック ("*") は処理実体ではないので飛ばす。
    const matched = matchedRoutes(c);
    const route =
      [...matched].reverse().find((r) => r.path !== "*" && r.path !== "/*")?.path ??
      matched.at(-1)?.path ??
      "";
    // Reading, exporting or clearing logs must not generate another log entry.
    if (!mid || !/^u[0-9a-f]{32}$/i.test(mid) || !route || route.includes("/diagnostics/")) return;
    await appendDiagnostic(
      mid,
      {
        appVersion: process.env.npm_package_version ?? "dev",
        buildNumber: process.env.VYLINE_BUILD_NUMBER ?? "unknown",
        platform: "web",
        runtime: `Bun ${Bun.version}`,
        os: `${process.platform} ${process.arch}`,
        http: { status, method: c.req.method, route },
        performance: { durationMs: Math.round(performance.now() - start) },
      },
      undefined,
      status >= 500 ? "error" : status >= 400 ? "warn" : "info",
    )
      // A full/unwritable log directory must never break the actual API.
      .catch(() => undefined);
    if (thrown) throw thrown;
  };
}
