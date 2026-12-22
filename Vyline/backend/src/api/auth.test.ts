import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { authLoginRateLimit, resetAuthLoginRateLimits } from "./auth.js";

function testApp() {
  const app = new Hono();
  app.use(authLoginRateLimit);
  app.post("/api/auth/login/email", (c) => c.json({ ok: true }));
  app.post("/api/auth/login/qr", (c) => c.json({ ok: true }));
  app.get("/api/auth/accounts", (c) => c.json({ ok: true }));
  return app;
}

test("login attempts are rate-limited per client IP", async () => {
  resetAuthLoginRateLimits();
  const app = testApp();
  const ip = "203.0.113.7";
  for (let i = 0; i < 10; i++) {
    const res = await app.request("/api/auth/login/email", {
      method: "POST",
      headers: { "x-vyline-remote-address": ip },
    });
    expect(res.status).toBe(200);
  }
  const limited = await app.request("/api/auth/login/email", {
    method: "POST",
    headers: { "x-vyline-remote-address": ip },
  });
  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBeTruthy();
  // A different IP is unaffected.
  const other = await app.request("/api/auth/login/email", {
    method: "POST",
    headers: { "x-vyline-remote-address": "203.0.113.8" },
  });
  expect(other.status).toBe(200);
});

test("non-login auth endpoints are not rate-limited", async () => {
  resetAuthLoginRateLimits();
  const app = testApp();
  for (let i = 0; i < 15; i++) {
    const res = await app.request("/api/auth/accounts", {
      headers: { "x-vyline-remote-address": "203.0.113.9" },
    });
    expect(res.status).toBe(200);
  }
});

// Access の有無は読み込み時の環境変数で決まるため、index.ts を子プロセスで動かし、
// [接続元, 追加ヘッダー] の順にログインを試して HTTP ステータスを返す。
function loginStatuses(
  attempts: [address: string, headers: Record<string, string>][],
  access: { teamDomain: string; audience: string } = { teamDomain: "", audience: "" },
): number[] {
  const script = `
    const { generateKeyPairSync, sign } = await import("node:crypto");
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    globalThis.fetch = async () =>
      Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k" }] });
    const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const input = b64({ alg: "RS256", kid: "k" }) + "." + b64({
      iss: ${JSON.stringify(access.teamDomain)},
      aud: ${JSON.stringify(access.audience)},
      exp: Math.floor(Date.now() / 1000) + 600,
    });
    const jwt = input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
    const { default: server } = await import(${JSON.stringify(new URL("../index.ts", import.meta.url).href)});
    const statuses = [];
    for (const [address, headers] of ${JSON.stringify(attempts)}) {
      const req = new Request("http://vyline.test/api/auth/restore", {
        method: "POST",
        headers: { "cf-access-jwt-assertion": jwt, ...headers },
        body: "{}",
      });
      // 実際の Bun と同じく、受け取った Request そのものでだけ接続元が引ける。
      const requestIP = (target) => (target === req ? { address } : null);
      statuses.push((await server.fetch(req, { requestIP })).status);
    }
    require("node:fs").writeFileSync("statuses.json", JSON.stringify(statuses));
    process.exit(0);
  `;
  const root = mkdtempSync(join(tmpdir(), "vyline-auth-rate-"));
  try {
    const result = Bun.spawnSync([process.execPath, "-e", script], {
      cwd: root,
      env: {
        ...process.env,
        VYLINE_DATA_DIR: root,
        VYLINE_STORAGE_DIR: join(root, "storage"),
        VYLINE_LOG_DIR: join(root, "logs"),
        VYLINE_LAN_ACCESS: "false",
        VYLINE_CONTAINER: "",
        VYLINE_CF_ACCESS_TEAM_DOMAIN: access.teamDomain,
        VYLINE_CF_ACCESS_AUD: access.audience,
        VYLINE_TAILSCALE_SIDECAR: "off",
      },
      stdout: "ignore",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return JSON.parse(readFileSync(join(root, "statuses.json"), "utf8")) as number[];
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const TEN_ALLOWED = Array<number>(10).fill(400); // accountId なしの 400 = 制限を通過

test("changing proxy headers does not reset the login limit", () => {
  const attempts = Array.from({ length: 11 }, (_, i): [string, Record<string, string>] => [
    "203.0.113.7",
    {
      "cf-connecting-ip": `198.51.100.${i}`,
      "x-forwarded-for": `198.51.100.${i}`,
      "x-vyline-remote-address": `198.51.100.${i}`,
    },
  ]);
  // 別の接続元は巻き込まれない。
  expect(loginStatuses([...attempts, ["203.0.113.8", {}]])).toEqual([...TEN_ALLOWED, 429, 400]);
}, 30_000);

test("clients behind verified Cloudflare Access are limited separately", () => {
  const from = (ip: string): [string, Record<string, string>] => [
    "127.0.0.1",
    { "cf-connecting-ip": ip },
  ];
  const attempts = Array.from({ length: 11 }, () => from("203.0.113.7"));
  const access = { teamDomain: "https://team.example", audience: "test-aud" };
  expect(loginStatuses([...attempts, from("203.0.113.8")], access)).toEqual([
    ...TEN_ALLOWED,
    429,
    400,
  ]);
}, 30_000);
