import { describe, expect, test } from "bun:test";
import { resolveLanAccess } from "./lanSubdeviceAuth.js";

const LAN_AUTH_PATH = new URL("./lanSubdeviceAuth.ts", import.meta.url).pathname;

function runLanAccess(env: Record<string, string>): string {
  const script = `const m = await import(${JSON.stringify(LAN_AUTH_PATH)}); console.log(m.LAN_ACCESS);`;
  const omitted = new Set(["VYLINE_LAN_ACCESS", "VYLINE_HOST", "VYLINE_CONTAINER"]);
  const childEnv: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => v !== undefined && !omitted.has(k)),
  ) as Record<string, string>;
  Object.assign(childEnv, env);
  const result = Bun.spawnSync(["bun", "-e", script], {
    env: childEnv,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

describe("resolveLanAccess", () => {
  test("loopback bind without an explicit choice stays local-only", () => {
    for (const host of ["127.0.0.1", "localhost", "::1", undefined]) {
      expect(resolveLanAccess({ lanAccess: undefined, host, container: false })).toBe(false);
    }
  });

  test("non-loopback bind without an explicit choice enables LAN mode (S-01)", () => {
    for (const host of ["0.0.0.0", "::", "192.168.1.10"]) {
      expect(resolveLanAccess({ lanAccess: undefined, host, container: false })).toBe(true);
    }
  });

  test("explicit true/false wins over the host inference", () => {
    expect(resolveLanAccess({ lanAccess: "true", host: "127.0.0.1", container: false })).toBe(true);
    expect(resolveLanAccess({ lanAccess: "false", host: "0.0.0.0", container: false })).toBe(false);
  });

  test("container deployments do not infer LAN mode from the host", () => {
    expect(resolveLanAccess({ lanAccess: undefined, host: "0.0.0.0", container: true })).toBe(
      false,
    );
    expect(resolveLanAccess({ lanAccess: "true", host: "0.0.0.0", container: true })).toBe(true);
  });
});

describe("LAN_ACCESS module value (subprocess)", () => {
  test("defaults to false on a loopback bind", () => {
    expect(runLanAccess({})).toBe("false");
  });

  test("becomes true on a non-loopback bind without an explicit choice", () => {
    expect(runLanAccess({ VYLINE_HOST: "0.0.0.0" })).toBe("true");
    expect(runLanAccess({ VYLINE_HOST: "192.168.1.10" })).toBe("true");
  });

  test("stays false on a non-loopback bind with an explicit false", () => {
    expect(runLanAccess({ VYLINE_HOST: "0.0.0.0", VYLINE_LAN_ACCESS: "false" })).toBe("false");
  });

  test("stays false on a container bind (public auth is Cloudflare Access)", () => {
    expect(runLanAccess({ VYLINE_HOST: "0.0.0.0", VYLINE_CONTAINER: "1" })).toBe("false");
  });
});
