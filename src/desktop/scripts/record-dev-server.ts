import { join } from "node:path";

/** 録画用の開発サーバーを起動する。.env の PORT などに左右されないよう、待ち受ける場所を固定する。 */
export function startDevServer(port: number) {
  return Bun.spawn(["bun", join(import.meta.dir, "dev.ts"), "--no-hmr"], {
    cwd: join(import.meta.dir, "..", "..", ".."),
    env: { ...process.env, PORT: String(port), VYLINE_LAN_ACCESS: "false" },
    stdout: "ignore",
    stderr: "inherit",
  });
}
