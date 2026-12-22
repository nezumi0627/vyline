/**
 * standalone.ts — Windows / Linux 配布版の入口
 *
 * 起動役とバックエンドを 1 つの実行ファイルに入れ、Bun ランタイムを二重に配らない。
 * 画面と設定ファイルは standalone-entry.ts がこの隣に埋め込む。
 */
import { join } from "node:path";

if (process.argv[2] === "--backend") {
  // 直下に置いたファイルは Bun 1.4.0・1.5.0 とも埋め込み後に開けないので、フォルダーに分けている。
  const data = join(import.meta.dir, "data");
  process.env.VYLINE_STATIC_DIR = join(import.meta.dir, "web");
  process.env.VYLINE_OPENAPI_PATH = join(data, "openapi.yaml");
  process.env.VYLINE_DESKTOP_PROFILE_FALLBACK = join(data, "desktop-profile.fallback.json");
  // export default の自動 serve は入口のモジュールでしか効かないので、ここで明示する。
  const { default: server } = await import("../Vyline/backend/src/index.js");
  Bun.serve(server);
} else if (process.platform === "win32") await import("./windows-launcher.js");
else await import("./linux-launcher.js");
