/** e2e/support/vyline.ts — 偽 LINE とバックエンドを、一時フォルダーのデータで動かす。 */

import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const backend = join(here, "../../../../backend/src/index.ts");

// 手元の設定で本番のデータや認証につながないよう、VYLINE_* は引き継がない
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("VYLINE_")),
);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function waitUntilUp(url: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`process exited with ${child.exitCode}: ${url}`);
    const up = await fetch(url).then(
      (r) => r.ok,
      () => false,
    );
    if (up) return;
    await sleep(100);
  }
  throw new Error(`not up in 30s: ${url}`);
}

async function stop(child: ChildProcess): Promise<void> {
  child.kill();
  while (child.exitCode === null && child.signalCode === null) await sleep(20);
}

export async function startVyline() {
  const dir = mkdtempSync(join(tmpdir(), "vyline-e2e-"));
  const [linePort, port] = [await freePort(), await freePort()];
  const lineUrl = `http://127.0.0.1:${linePort}`;
  const url = `http://127.0.0.1:${port}`;

  const line = spawn("bun", [join(here, "fakeLine.ts"), String(linePort), dir], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  const children = [line];
  // 途中で失敗しても、起動したものを残さない
  process.on("exit", () => children.forEach((child) => child.kill()));

  const startBackend = async () => {
    const child = spawn("bun", ["--preload", join(here, "redirectLine.ts"), backend], {
      cwd: dir,
      stdio: ["ignore", process.env.E2E_LOG ? "inherit" : "ignore", "inherit"],
      env: {
        ...baseEnv,
        NODE_ENV: "production",
        PORT: String(port),
        VYLINE_CORS_ORIGIN: url,
        VYLINE_DATA_DIR: dir,
        VYLINE_STORAGE_DIR: join(dir, "storage"),
        VYLINE_LOG_DIR: join(dir, "logs"),
        VYLINE_CDN_CACHE_DIR: join(dir, "cdn"),
        VYLINE_ICON_CACHE_DIR: join(dir, "icons"),
        VYLINE_MEDIA_STORAGE_DIR: join(dir, "media"),
        VYLINE_OPS_LISTEN_DELAY_MS: "100",
        VYLINE_OPS_POLL_MS: "100",
        VYLINE_OPS_IDLE_MS: "100",
        E2E_FAKE_LINE_URL: lineUrl,
      },
    });
    children.push(child);
    await waitUntilUp(`${url}/healthz`, child);
    return child;
  };

  await waitUntilUp(`${lineUrl}/__fake/sent`, line);
  let server = await startBackend();

  return {
    url,
    async restart() {
      await stop(server);
      server = await startBackend();
    },
    async receive(text: string) {
      await fetch(`${lineUrl}/__fake/receive`, { method: "POST", body: text });
    },
    async sentTexts() {
      const response = await fetch(`${lineUrl}/__fake/sent`);
      return (await response.json()) as string[];
    },
    async stop() {
      await Promise.all([stop(server), stop(line)]);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
