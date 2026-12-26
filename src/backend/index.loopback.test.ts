/**
 * 入口 (index.ts) が、書き込みの Origin はいつも、Host は loopback で待ち受けるときに確かめるか。
 * 設定は読み込み時の環境変数で決まるため、子プロセスで本物のサーバーを動かす。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";

const PROXY = "https://vyline.example";
const PROXY_JWT = {
  VYLINE_JWT_ISSUER: "https://idp.example",
  VYLINE_JWT_AUD: "vyline",
  VYLINE_JWT_HEADER: "X-Id-Token",
  VYLINE_JWT_ALLOWED: "sub:owner",
};

if (!process.env.VYLINE_LOOPBACK_TEST_CHILD) {
  test.each([
    ["the default", {}, "checked"],
    ["::1", { VYLINE_HOST: "::1" }, "checked"],
    ["loopback behind an authenticating proxy", PROXY_JWT, "open"],
    ["0.0.0.0 without LAN mode", { VYLINE_HOST: "0.0.0.0", VYLINE_LAN_ACCESS: "false" }, "open"],
    ["LAN mode", { VYLINE_LAN_ACCESS: "true" }, "open"],
  ])(
    "the entry checks the host on %s",
    async (_name, env, expected) => {
      const root = mkdtempSync(join(tmpdir(), "vyline-loopback-"));
      // 手元の .env の設定を持ち込まない
      const inherited = Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !name.startsWith("VYLINE_")),
      );
      try {
        const child = Bun.spawn([process.execPath, "test", fileURLToPath(import.meta.url)], {
          cwd: root,
          env: {
            ...inherited,
            VYLINE_CORS_ORIGIN: PROXY,
            VYLINE_DATA_DIR: root,
            VYLINE_STORAGE_DIR: join(root, "storage"),
            VYLINE_LOG_DIR: join(root, "logs"),
            VYLINE_LOOPBACK_TEST_CHILD: expected,
            ...env,
          },
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, code] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
        expect(stderr).toContain("0 fail");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    30_000,
  );
} else {
  const { default: server } = await import("./index.js");

  test("every route goes through the checks", async () => {
    const checked = process.env.VYLINE_LOOPBACK_TEST_CHILD === "checked";
    const real = Bun.serve({ ...server, port: 0, hostname: "127.0.0.1" });
    const send = async (path: string, method: string, headers: Record<string, string>) => {
      const response = await fetch(`http://127.0.0.1:${real.port}${path}`, { method, headers });
      if (response.status === 403) return /(host|origin) not allowed/.test(await response.text());
      // events/stream は開いたままになるので、本文を待たない
      await response.body?.cancel();
      return false;
    };
    const upgrade = { connection: "Upgrade", upgrade: "websocket" };
    try {
      for (const path of ["/", "/healthz", "/api/auth/accounts", "/mcp", "/v1/accounts"]) {
        expect(await send(path, "GET", { host: "other.example" })).toBe(checked);
        expect(await send(path, "POST", { origin: "https://other.example" })).toBe(true);
        expect(await send(path, "GET", {})).toBe(false);
        expect(await send(path, "POST", { host: "vyline.example", origin: PROXY })).toBe(false);
      }
      const socket = { ...upgrade, host: "other.example", origin: "http://other.example" };
      expect(await send("/line/a/call/ws", "GET", socket)).toBe(checked);
      const stream = await send("/api/line/a/events/stream", "GET", { host: "other.example" });
      expect(stream).toBe(checked);
    } finally {
      await real.stop(true);
    }
  });
}
