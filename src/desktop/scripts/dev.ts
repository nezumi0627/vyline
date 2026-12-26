import { join } from "node:path";
import index from "../index.html";
import { proxyApi } from "./api-proxy.ts";
import { buildServiceWorker } from "./service-worker.ts";

const backend = process.env.VYLINE_BACKEND_URL ?? "http://127.0.0.1:3001";
const publicDir = join(import.meta.dir, "../public");
const publicFiles = Object.fromEntries(
  [...new Bun.Glob("**/*").scanSync(publicDir)].map((file) => [
    `/${file.replaceAll("\\", "/")}`,
    Bun.file(join(publicDir, file)),
  ]),
);

const server = Bun.serve({
  hostname: process.env.VYLINE_LAN_ACCESS === "true" ? "0.0.0.0" : "127.0.0.1",
  // package.json の --no-env-file は、.env の PORT (backend 用) を使わないため。
  // preview_start (autoPort) は PORT 環境変数で空きポートを渡す。未設定なら通常どおり 5173
  port: process.env.PORT || 5173,
  // 実行時エラーの表示が画面を覆うので、録画スクリプトは --no-hmr で起動する
  development: { hmr: !process.argv.includes("--no-hmr") },
  // 既定の 10 秒では SSE の heartbeat (20 秒間隔) の前に切れる。大きさの上限は backend が見る
  idleTimeout: 0,
  maxRequestBodySize: Number.MAX_SAFE_INTEGER,
  routes: {
    ...publicFiles,
    "/sw.js": new Response(await buildServiceWorker(), {
      headers: { "Content-Type": "text/javascript;charset=utf-8" },
    }),
    "/api/*": (req) => proxyApi(req, backend),
    "/*": index,
  },
});
console.log(`frontend: ${server.url}`);
