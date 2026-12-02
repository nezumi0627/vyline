// Tailscale Go サイドカーの supervisor。
//
// サイドカー (Vyline/sidecar, tsnet) はバックエンドと別プロセスで動くため、
// ここで起動・監視・再起動と、制御 API (127.0.0.1:48157) への橋渡しを行う。
// バイナリが無い環境では何もせず、Vyline 本体の起動を妨げない。
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { childLogger } from "./logger.js";

const log = childLogger("tailscaleSidecar");

// bun の型定義では ChildProcess に exit / error イベントの on が含まれない
// ため、利用する2つのイベントだけを補った型で受ける（実行時は Node 互換）。
type SidecarProcess = ChildProcess & {
  on(event: "exit", listener: (code: number | null) => void): SidecarProcess;
  on(event: "error", listener: (error: Error) => void): SidecarProcess;
};

const CONTROL_ADDR = process.env.VYLINE_TAILSCALE_CONTROL_ADDR ?? "127.0.0.1:48157";
const MAX_RESTARTS = 5;

export type SidecarState = "running" | "stopped" | "unavailable" | "disabled";

let child: ChildProcess | null = null;
let state: SidecarState = "unavailable";
let restarts = 0;
let shuttingDown = false;

function resolveSidecarBinary(): string | null {
  const configured = process.env.VYLINE_TAILSCALE_SIDECAR;
  if (configured === "off") return null;
  if (configured) return existsSync(configured) ? configured : null;
  const name =
    process.platform === "win32" ? "vyline-tailscale-sidecar.exe" : "vyline-tailscale-sidecar";
  const candidates = [
    join("/usr/local/bin", name),
    join(process.cwd(), "Vyline", "sidecar", name),
    join(process.cwd(), "sidecar", name),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export function tailscaleSidecarState(): SidecarState {
  if (process.env.VYLINE_TAILSCALE_SIDECAR === "off") return "disabled";
  return state;
}

async function sidecarControl(path: string, method: "GET" | "POST" = "GET"): Promise<unknown> {
  const response = await fetch(`http://${CONTROL_ADDR}${path}`, {
    method,
    signal: AbortSignal.timeout(5000),
  });
  return response.json().catch(() => null);
}

export async function getTailscaleStatus(): Promise<{ sidecar: SidecarState; tailnet: unknown }> {
  const current = tailscaleSidecarState();
  if (current !== "running") return { sidecar: current, tailnet: null };
  const tailnet = await sidecarControl("/status").catch(() => null);
  return { sidecar: current, tailnet };
}

export async function requestTailscaleLogin(): Promise<unknown> {
  return sidecarControl("/login", "POST");
}

export async function setTailscaleUp(up: boolean): Promise<unknown> {
  return sidecarControl(up ? "/up" : "/down", "POST");
}

export function startTailscaleSidecar(backendPort: number): void {
  if (process.env.VYLINE_TAILSCALE_SIDECAR === "off") {
    state = "disabled";
    return;
  }
  const binary = resolveSidecarBinary();
  if (!binary) {
    state = "unavailable";
    log.info("tailscale sidecar binary not found; tailnet access is disabled");
    return;
  }
  const launch = () => {
    const proc = spawn(binary, [], {
      env: {
        ...process.env,
        VYLINE_BACKEND_URL: `http://127.0.0.1:${backendPort}`,
        VYLINE_TAILSCALE_CONTROL_ADDR: CONTROL_ADDR,
        VYLINE_TAILSCALE_STATE_DIR:
          process.env.VYLINE_TAILSCALE_STATE_DIR ?? join(process.cwd(), "data", "tailscale"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    }) as SidecarProcess;
    child = proc;
    state = "running";
    proc.stdout?.on("data", (chunk: Buffer) => log.info({ sidecar: true }, String(chunk).trim()));
    proc.stderr?.on("data", (chunk: Buffer) => log.warn({ sidecar: true }, String(chunk).trim()));
    proc.on("exit", (code) => {
      if (child === proc) child = null;
      state = "stopped";
      if (shuttingDown) return;
      if (restarts >= MAX_RESTARTS) {
        log.warn({ code }, "tailscale sidecar exited too many times; not restarting");
        return;
      }
      restarts += 1;
      const delayMs = 2000 * restarts;
      log.warn({ code, delayMs }, "tailscale sidecar exited; restarting");
      setTimeout(launch, delayMs).unref?.();
    });
    proc.on("error", (error) => {
      state = "stopped";
      log.warn({ error }, "tailscale sidecar failed to start");
    });
  };
  launch();

  // シグナルを受けたら子を止め、同じシグナルを自分へ送り直して本体も
  // 終了させる。ハンドラーだけ登録すると既定の終了動作が置き換わり、
  // 本体が残って Docker stop が強制終了待ちになる。
  const shutdown = (signal: NodeJS.Signals) => {
    shuttingDown = true;
    child?.kill("SIGTERM");
    process.kill(process.pid, signal);
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}
