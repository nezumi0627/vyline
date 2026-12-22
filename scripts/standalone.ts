/**
 * standalone.ts — Windows / Linux 配布版の入口
 *
 * 起動役とバックエンドを 1 つの実行ファイルに入れ、Bun ランタイムを二重に配らない。
 */
export {};

if (process.argv[2] === "--backend") {
  // export default の自動 serve は入口のモジュールでしか効かないので、ここで明示する。
  const { default: server } = await import("../Vyline/backend/src/index.js");
  Bun.serve(server);
} else if (process.platform === "win32") await import("./windows-launcher.js");
else await import("./linux-launcher.js");
