import { describe, expect, test } from "bun:test";
import { resolveCfAccessState } from "./cfAccess.js";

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
