import { describe, expect, test } from "bun:test";

process.env.VYLINE_CF_ACCESS_TEAM_DOMAIN = "https://team.example";
process.env.VYLINE_CF_ACCESS_AUD = "test-aud";

// 動的 import: 上の環境変数設定のあとに評価させ、モジュール初期化時の
// state がテスト用のチーム設定で決まるようにする。静的 import だと
// ホイストされて設定前に評価されてしまう。
const { isForcedJwksRefetchAllowed, resolveCfAccessState } = await import("./cfAccess.js");

const CF_ACCESS_PATH = new URL("./cfAccess.ts", import.meta.url).pathname;

function runCfAccessCheck(env: Record<string, string>): { stdout: string; exitCode: number } {
  const script = [
    `const m = await import(${JSON.stringify(CF_ACCESS_PATH)});`,
    `const res = await m.checkCfAccess(new Request("http://127.0.0.1:3001/api/auth/accounts"));`,
    `console.log(res ? res.status : "null");`,
    `try { m.assertContainerAccessConfigured(); console.log("assert-ok"); }`,
    `catch (e) { console.log("assert-throw"); }`,
  ].join("\n");
  const omitted = new Set([
    "VYLINE_CONTAINER",
    "VYLINE_CF_ACCESS_TEAM_DOMAIN",
    "VYLINE_CF_ACCESS_AUD",
  ]);
  const childEnv: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => v !== undefined && !omitted.has(k)),
  ) as Record<string, string>;
  Object.assign(childEnv, env);
  const result = Bun.spawnSync(["bun", "-e", script], {
    env: childEnv,
    stdout: "pipe",
    stderr: "pipe",
  });
  return { stdout: result.stdout.toString(), exitCode: result.exitCode ?? -1 };
}

describe("resolveCfAccessState", () => {
  test("disables verification when both variables are unset (local run)", () => {
    expect(resolveCfAccessState({ teamDomain: "", audience: "", container: false })).toEqual({
      kind: "disabled",
    });
  });

  test("fails closed when container-marked without Access variables (S-01)", () => {
    expect(resolveCfAccessState({ teamDomain: "", audience: "", container: true })).toEqual({
      kind: "containerWithoutAccess",
    });
  });

  test("treats a half configuration as misconfigured", () => {
    expect(
      resolveCfAccessState({ teamDomain: "team.example", audience: "", container: false }),
    ).toEqual({ kind: "misconfigured" });
    expect(resolveCfAccessState({ teamDomain: "", audience: "aud", container: true })).toEqual({
      kind: "misconfigured",
    });
  });

  test("normalizes the team domain to https and trims whitespace", () => {
    expect(
      resolveCfAccessState({
        teamDomain: "http://team.example///",
        audience: "  aud  ",
        container: true,
      }),
    ).toEqual({
      kind: "enabled",
      config: { teamDomain: "https://team.example", audience: "aud" },
    });
  });
});

describe("checkCfAccess fail-closed behaviour (subprocess, S-01)", () => {
  test("container without Access variables rejects all requests with 503", () => {
    const { stdout, exitCode } = runCfAccessCheck({ VYLINE_CONTAINER: "1" });
    expect(exitCode).toBe(0);
    expect(stdout).toContain("503");
    expect(stdout).toContain("assert-throw");
  });

  test("local run without Access variables passes requests through", () => {
    const { stdout, exitCode } = runCfAccessCheck({});
    expect(exitCode).toBe(0);
    expect(stdout).toContain("null");
    expect(stdout).toContain("assert-ok");
  });

  test("container with both Access variables requires a token (401, no JWKS fetch)", () => {
    const { stdout, exitCode } = runCfAccessCheck({
      VYLINE_CONTAINER: "1",
      VYLINE_CF_ACCESS_TEAM_DOMAIN: "https://team.example",
      VYLINE_CF_ACCESS_AUD: "aud",
    });
    expect(exitCode).toBe(0);
    expect(stdout).toContain("401");
    expect(stdout).toContain("assert-ok");
  });

  test("container with a half configuration rejects with 503", () => {
    const { stdout, exitCode } = runCfAccessCheck({
      VYLINE_CONTAINER: "1",
      VYLINE_CF_ACCESS_TEAM_DOMAIN: "https://team.example",
    });
    expect(exitCode).toBe(0);
    expect(stdout).toContain("503");
    expect(stdout).toContain("assert-throw");
  });
});

describe("isForcedJwksRefetchAllowed (S-04)", () => {
  test("allows the first forced refetch and throttles repeats within 60s", () => {
    const now = Date.now();
    expect(isForcedJwksRefetchAllowed(0, now)).toBe(true);
    expect(isForcedJwksRefetchAllowed(now, now + 59_999)).toBe(false);
    expect(isForcedJwksRefetchAllowed(now, now + 60_000)).toBe(true);
  });
});

describe("unknown-kid forced refetch throttling (S-04)", () => {
  test("fetches JWKS at most twice across repeated unknown-kid tokens", async () => {
    // サブプロセスで実行する: 他のテストファイルが cfAccess.js を先に
    // 読み込むとモジュール初期化時の state が共有され、プロセス内では
    // 有効なチーム設定で検証できないため (S-01 のテストと同型)。
    const script = [
      `const m = await import(${JSON.stringify(CF_ACCESS_PATH)});`,
      "let fetchCalls = 0;",
      "globalThis.fetch = (async () => { fetchCalls++; return { ok: true, json: async () => ({ keys: [] }) }; });",
      `const b64 = (s) => Buffer.from(s, "utf8").toString("base64url");`,
      `const header = b64(JSON.stringify({ alg: "RS256", kid: "unknown-kid" }));`,
      `const payload = b64(JSON.stringify({ iss: "https://team.example", aud: "test-aud", exp: Math.floor(Date.now() / 1000) + 600 }));`,
      `const token = header + "." + payload + "." + b64("sig");`,
      `const req = () => new Request("http://127.0.0.1:3001/api/auth/accounts", { headers: { "cf-access-jwt-assertion": token } });`,
      "const first = await m.checkCfAccess(req());",
      "const second = await m.checkCfAccess(req());",
      `console.log((first ? first.status : "null") + " " + (second ? second.status : "null") + " " + fetchCalls);`,
    ].join("\n");
    const omitted = new Set([
      "VYLINE_CONTAINER",
      "VYLINE_CF_ACCESS_TEAM_DOMAIN",
      "VYLINE_CF_ACCESS_AUD",
    ]);
    const childEnv: Record<string, string> = Object.fromEntries(
      Object.entries(process.env).filter(([k, v]) => v !== undefined && !omitted.has(k)),
    ) as Record<string, string>;
    childEnv.VYLINE_CF_ACCESS_TEAM_DOMAIN = "https://team.example";
    childEnv.VYLINE_CF_ACCESS_AUD = "test-aud";
    const result = Bun.spawnSync(["bun", "-e", script], {
      env: childEnv,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [first, second, fetchCalls] = result.stdout.toString().trim().split(" ");
    expect(result.exitCode).toBe(0);
    expect(first).toBe("401");
    expect(second).toBe("401");
    // 1回目: 初回取得 + 強制再取得。2回目: キャッシュ利用 + 強制再取得は
    // 60秒制限で抑制される。修正前は 2回目も強制再取得していた (計3回)。
    expect(fetchCalls).toBe("2");
  });
});

describe("JWKS fetch timeout (S-04)", () => {
  test("a hanging JWKS endpoint fails within the timeout instead of stalling", async () => {
    const script = [
      `const m = await import(${JSON.stringify(CF_ACCESS_PATH)});`,
      `const b64 = (s) => Buffer.from(s, "utf8").toString("base64url");`,
      `const header = b64(JSON.stringify({ alg: "RS256", kid: "unknown-kid" }));`,
      `const payload = b64(JSON.stringify({ iss: "https://10.255.255.1", aud: "test-aud", exp: Math.floor(Date.now() / 1000) + 600 }));`,
      `const token = header + "." + payload + "." + b64("sig");`,
      `const req = new Request("http://127.0.0.1:3001/api/auth/accounts", { headers: { "cf-access-jwt-assertion": token } });`,
      "const start = Date.now();",
      "const res = await m.checkCfAccess(req);",
      `console.log((res ? res.status : "null") + " " + (Date.now() - start));`,
    ].join("\n");
    const childEnv: Record<string, string> = Object.fromEntries(
      Object.entries(process.env).filter(([k, v]) => v !== undefined),
    ) as Record<string, string>;
    childEnv.VYLINE_CF_ACCESS_TEAM_DOMAIN = "https://10.255.255.1";
    childEnv.VYLINE_CF_ACCESS_AUD = "test-aud";
    const result = Bun.spawnSync(["bun", "-e", script], {
      env: childEnv,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [status, elapsed] = result.stdout.toString().trim().split(" ");
    expect(result.exitCode).toBe(0);
    expect(status).toBe("401");
    expect(Number(elapsed)).toBeLessThan(15_000);
  }, 20_000);
});
