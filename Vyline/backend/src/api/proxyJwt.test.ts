import {
  constants,
  createHmac,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type JsonWebKey,
  type KeyObject,
} from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { resolveProxyJwtState } from "./proxyJwt.js";

const ISSUER = "https://idp.example/tenant/v2.0";
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`;
const JWKS = "https://idp.example/tenant/keys";
const HEADER = "x-id-token";
const ENV = {
  VYLINE_JWT_ISSUER: ISSUER,
  VYLINE_JWT_AUD: "vyline",
  VYLINE_JWT_HEADER: "X-Id-Token",
  VYLINE_JWT_ALLOWED: "sub:owner-1, email:Me@Example.com",
};
const ENV_NAMES = [
  ...Object.keys(ENV),
  "VYLINE_JWT_JWKS_URL",
  "VYLINE_CF_ACCESS_TEAM_DOMAIN",
  "VYLINE_CF_ACCESS_AUD",
];

interface Key {
  kid: string;
  alg: string;
  privateKey: KeyObject;
  jwk: JsonWebKey & { kid: string };
}

function newKey(kid: string, alg: "RS256" | "ES256" | "ES384"): Key {
  const { privateKey, publicKey } =
    alg === "RS256"
      ? generateKeyPairSync("rsa", { modulusLength: 2048 })
      : generateKeyPairSync("ec", { namedCurve: alg === "ES256" ? "P-256" : "P-384" });
  return { kid, alg, privateKey, jwk: { ...publicKey.export({ format: "jwk" }), kid } };
}

const rsa = newKey("rsa", "RS256");
const ec = newKey("ec", "ES256");
const p384 = newKey("p384", "ES384");
const stranger = newKey("ec", "ES256");

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);

function jwt(claims: Record<string, unknown> = {}, key = ec, header = {}): string {
  const payload = { iss: ISSUER, aud: "vyline", sub: "owner-1", exp: now() + 60, ...claims };
  const input = `${encode({ alg: key.alg, kid: key.kid, ...header })}.${encode(payload)}`;
  const signature = sign("sha256", Buffer.from(input), {
    key: key.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${input}.${signature.toString("base64url")}`;
}

const originalFetch = globalThis.fetch;
const originalEnv = ENV_NAMES.map((name) => [name, process.env[name]] as const);
let responses: Record<string, () => Response | Promise<Response>> = {};
let fetched: string[] = [];

beforeEach(() => {
  fetched = [];
  responses = {
    [DISCOVERY]: () => Response.json({ issuer: ISSUER, jwks_uri: JWKS }),
    [JWKS]: () => Response.json({ keys: [rsa.jwk, ec.jwk, p384.jwk] }),
  };
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    fetched.push(url);
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    return (responses[url] ?? (() => new Response("not found", { status: 404 })))();
  }) as unknown as typeof fetch;
});

function setEnv(entries: Iterable<readonly [string, string | undefined]>) {
  for (const [name, value] of entries) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

afterAll(() => {
  globalThis.fetch = originalFetch;
  setEnv(originalEnv);
});

/** 設定は読み込み時に決まるため、設定ごとに読み込み直す。 */
async function appWith(env: Record<string, string> = {}) {
  setEnv(ENV_NAMES.map((name) => [name, { ...ENV, ...env }[name]]));
  const access = (await import(
    `./cfAccess.ts?test=${crypto.randomUUID()}`
  )) as typeof import("./cfAccess.js");
  const app = new Hono();
  app.use("*", access.requireCfAccess);
  app.get("*", (c) => c.text("ok"));
  const status = async (token?: string, path = "/api/line", header = HEADER) =>
    (await app.request(path, token ? { headers: { [header]: token } } : {})).status;
  return Object.assign(status, { access });
}

test("accepts RS256 and ES256 tokens, finding the keys by discovery", async () => {
  const status = await appWith();
  expect(await status(jwt({}, ec))).toBe(200);
  expect(await status(jwt({ aud: ["other", "vyline"] }, rsa))).toBe(200);
  expect(fetched).toEqual([DISCOVERY, JWKS]);
});

test("rejects requests without the header, except the health check", async () => {
  const status = await appWith();
  expect(await status()).toBe(401);
  expect(await status("not-a-jwt")).toBe(401);
  expect(await status(jwt(), "/api/line", "cf-access-jwt-assertion")).toBe(401);
  expect(await status(undefined, "/healthz")).toBe(200);
});

test("does not trust Cloudflare headers", async () => {
  expect((await appWith()).access.IS_CF_ACCESS_ENABLED).toBe(false);
});

test("rejects another issuer or application", async () => {
  const status = await appWith();
  expect(await status(jwt({ iss: `${ISSUER}/` }))).toBe(401);
  expect(await status(jwt({ iss: undefined }))).toBe(401);
  expect(await status(jwt({ aud: "another-app" }))).toBe(401);
  expect(await status(jwt({ aud: undefined }))).toBe(401);
});

test("checks exp, and nbf with 60 seconds of clock skew", async () => {
  const status = await appWith();
  expect(await status(jwt({ exp: now() - 1 }))).toBe(401);
  expect(await status(jwt({ exp: undefined }))).toBe(401);
  expect(await status(jwt({ exp: String(now() + 60) }))).toBe(401);
  expect(await status(jwt({ nbf: now() + 50 }))).toBe(200);
  expect(await status(jwt({ nbf: now() + 70 }))).toBe(401);
  expect(await status(jwt({ nbf: String(now()) }))).toBe(401);
});

test("checks exp after the keys arrive", async () => {
  const status = await appWith();
  responses[JWKS] = async () => {
    await Bun.sleep(1_100);
    return Response.json({ keys: [ec.jwk] });
  };
  expect(await status(jwt({ exp: Date.now() / 1000 + 0.5 }))).toBe(401);
});

describe("the allowed people", () => {
  const person = (claims: Record<string, unknown>) => jwt({ sub: "someone", ...claims });

  test("sub must match exactly", async () => {
    const status = await appWith();
    expect(await status(jwt({ sub: "owner-2" }))).toBe(401);
    expect(await status(jwt({ sub: "OWNER-1" }))).toBe(401);
    expect(await status(jwt({ sub: undefined }))).toBe(401);
    expect(await status(jwt({ sub: ["owner-1"] }))).toBe(401);
  });

  test("email ignores case, and must be verified by the issuer", async () => {
    const status = await appWith();
    expect(await status(person({ email: "ME@example.com", email_verified: true }))).toBe(200);
    expect(await status(person({ email: "you@example.com", email_verified: true }))).toBe(401);
    expect(await status(person({ email: "me@example.com", email_verified: false }))).toBe(401);
    expect(await status(person({ email: "me@example.com" }))).toBe(401);
    // Pomerium の jwt_claims_headers などは文字列にすることがある。真偽値だけを認める。
    expect(await status(person({ email: "me@example.com", email_verified: "true" }))).toBe(401);
  });

  test("a sub that looks like an allowed email is not that email", async () => {
    const status = await appWith();
    expect(await status(jwt({ sub: "me@example.com" }))).toBe(401);
    expect(await status(jwt({ sub: "email:me@example.com" }))).toBe(401);
  });
});

describe("signatures", () => {
  test("rejects a token signed by another key, or changed after signing", async () => {
    const status = await appWith();
    expect(await status(jwt({}, stranger))).toBe(401);
    const [header, , signature] = jwt().split(".");
    const [, payload] = jwt({ exp: now() + 9999 }).split(".");
    expect(await status(`${header}.${payload}.${signature}`)).toBe(401);
  });

  test("rejects none, and HS256 signed with the public key", async () => {
    const status = await appWith();
    const [, payload] = jwt().split(".");
    for (const alg of ["none", "None", ""]) {
      expect(await status(`${encode({ alg, kid: "ec" })}.${payload}.`)).toBe(401);
    }
    const pem = createPublicKey(rsa.privateKey).export({ type: "spki", format: "pem" });
    for (const secret of [pem, JSON.stringify(rsa.jwk)]) {
      const input = `${encode({ alg: "HS256", kid: "rsa" })}.${payload}`;
      const mac = createHmac("sha256", secret).update(input).digest("base64url");
      expect(await status(`${input}.${mac}`)).toBe(401);
    }
    expect(fetched).toEqual([]);
  });

  test("rejects a key type that does not belong to the algorithm", async () => {
    const status = await appWith();
    // 署名そのものは正しいが、alg と鍵の種類が合わない。
    expect(await status(jwt({}, ec, { alg: "RS256" }))).toBe(401);
    expect(await status(jwt({}, rsa, { alg: "ES256" }))).toBe(401);
    expect(await status(jwt({}, p384, { alg: "ES256" }))).toBe(401);
    expect(await status(jwt({}, p384))).toBe(401);
  });

  test("rejects RSA-PSS, and ES256 signatures in the DER form", async () => {
    const status = await appWith();
    const resign = (token: string, options: Parameters<typeof sign>[2]) => {
      const input = token.slice(0, token.lastIndexOf("."));
      return `${input}.${sign("sha256", Buffer.from(input), options).toString("base64url")}`;
    };
    const padding = constants.RSA_PKCS1_PSS_PADDING;
    const pss = resign(jwt({}, rsa), { key: rsa.privateKey, padding });
    expect(await status(pss)).toBe(401);
    expect(await status(resign(jwt(), { key: ec.privateKey, dsaEncoding: "der" }))).toBe(401);
  });
});

describe("fetching the keys", () => {
  test("uses VYLINE_JWT_JWKS_URL as is, for issuers that are not URLs", async () => {
    const jwksUrl = "https://vyline.example/.well-known/pomerium/jwks.json";
    responses[jwksUrl] = () => Response.json({ keys: [ec.jwk] });
    const status = await appWith({
      VYLINE_JWT_ISSUER: "vyline.example",
      VYLINE_JWT_AUD: "vyline.example",
      VYLINE_JWT_JWKS_URL: jwksUrl,
    });
    expect(await status(jwt({ iss: "vyline.example", aud: ["vyline.example"] }))).toBe(200);
    expect(fetched).toEqual([jwksUrl]);
  });

  test.each([
    ["another issuer", { issuer: "https://idp.example/other", jwks_uri: JWKS }],
    ["keys on another host", { issuer: ISSUER, jwks_uri: "https://keys.example/keys" }],
    ["keys on another port", { issuer: ISSUER, jwks_uri: "https://idp.example:8443/keys" }],
    ["keys over http", { issuer: ISSUER, jwks_uri: "http://idp.example/tenant/keys" }],
    ["no keys", { issuer: ISSUER }],
  ])("rejects discovery that names %s", async (_name, document) => {
    responses[DISCOVERY] = () => Response.json(document);
    const status = await appWith();
    expect(await status(jwt())).toBe(401);
    expect(fetched).toEqual([DISCOVERY]);
  });

  test("answers 401 when the keys cannot be read, and recovers later", async () => {
    const keys = responses[JWKS]!;
    const status = await appWith();
    responses[JWKS] = () => new Response("down", { status: 500 });
    expect(await status(jwt())).toBe(401);
    responses[JWKS] = () => Promise.reject(new Error("unreachable"));
    expect(await status(jwt())).toBe(401);
    responses[JWKS] = () => new Response("not json");
    expect(await status(jwt())).toBe(401);
    responses[JWKS] = keys;
    expect(await status(jwt())).toBe(200);
  });

  test("does not fetch again and again for unknown keys", async () => {
    const status = await appWith();
    for (let i = 0; i < 20; i++) {
      expect(await status(jwt({}, ec, { kid: `unknown-${i}` }))).toBe(401);
    }
    // 初回の取得と、強制再取得の 1 回だけ。
    expect(fetched).toEqual([DISCOVERY, JWKS, DISCOVERY, JWKS]);
    expect(await status(jwt())).toBe(200);
  });
});

test("refuses redirects from a real server", async () => {
  globalThis.fetch = originalFetch;
  const server = Bun.serve({
    port: 0,
    fetch: (req) =>
      new URL(req.url).pathname === "/keys"
        ? Response.json({ keys: [ec.jwk] })
        : Response.redirect("/keys"),
  });
  try {
    const { createJwtVerifier } = await import("./proxyJwt.js");
    const verifierFor = (path: string) =>
      createJwtVerifier({
        issuer: ISSUER,
        audience: "vyline",
        algorithms: ["ES256"],
        jwksUrl: new URL(path, server.url).href,
      });
    expect(await verifierFor("/keys")(jwt())).toMatchObject({ sub: "owner-1" });
    await expect(verifierFor("/moved")(jwt())).rejects.toThrow();
  } finally {
    await server.stop(true);
  }
});

describe("settings", () => {
  const reason = (env: Record<string, string>) => {
    const state = resolveProxyJwtState({ ...ENV, ...env });
    return state.kind === "misconfigured" ? state.reason : state.kind;
  };

  test("is off by default, and blank values count as unset", () => {
    expect(resolveProxyJwtState({})).toEqual({ kind: "disabled" });
    expect(resolveProxyJwtState({ VYLINE_JWT_ISSUER: " " })).toEqual({ kind: "disabled" });
  });

  test("reads the settings", () => {
    expect(resolveProxyJwtState(ENV)).toEqual({
      kind: "enabled",
      config: {
        issuer: ISSUER,
        audience: "vyline",
        header: "x-id-token",
        allowed: new Set(["sub:owner-1", "email:me@example.com"]),
        jwksUrl: undefined,
      },
    });
  });

  test.each(Object.keys(ENV))("needs %s", (name) => {
    expect(reason({ [name]: "" })).toContain("must all be set");
  });

  test("a key URL alone is not enough", () => {
    expect(resolveProxyJwtState({ VYLINE_JWT_JWKS_URL: JWKS }).kind).toBe("misconfigured");
  });

  test.each([
    "Authorization",
    "Cookie",
    "Host",
    "Origin",
    "Proxy-Authorization",
    "Sec-WebSocket-Protocol",
    "Cf-Access-Jwt-Assertion",
    "X-Vyline-Local-Request",
    "X-Forwarded-For",
    "X-Id Token",
    "X-Id-Token:",
    "X_Id_Token",
    "ヘッダー",
  ])("refuses the header %s", (header) => {
    expect(reason({ VYLINE_JWT_HEADER: header })).toContain("VYLINE_JWT_HEADER");
  });

  test.each(["X-Pomerium-Jwt-Assertion", "Teleport-Jwt-Assertion"])(
    "accepts the header %s",
    (header) => {
      expect(reason({ VYLINE_JWT_HEADER: header })).toBe("enabled");
    },
  );

  test("reads keys over https only", () => {
    expect(reason({ VYLINE_JWT_ISSUER: "http://idp.example" })).toContain("https");
    expect(reason({ VYLINE_JWT_ISSUER: "vyline.example" })).toContain("https");
    expect(reason({ VYLINE_JWT_JWKS_URL: "http://idp.example/keys" })).toContain("https");
    expect(reason({ VYLINE_JWT_JWKS_URL: "idp.example/keys" })).toContain("https");
  });

  test.each(["me@example.com", "sub:a,b", "sub:", "email:", "email:me", "SUB:a", ","])(
    "refuses the allowed list %p",
    (allowed) => {
      expect(reason({ VYLINE_JWT_ALLOWED: allowed })).toContain("VYLINE_JWT_ALLOWED");
    },
  );

  test("cannot be combined with Cloudflare Access", () => {
    expect(reason({ VYLINE_CF_ACCESS_TEAM_DOMAIN: "team.example" })).toContain("together");
    expect(reason({ VYLINE_CF_ACCESS_AUD: "aud" })).toContain("together");
  });

  test("a mistake refuses every request and the start", async () => {
    const status = await appWith({ VYLINE_JWT_AUD: "" });
    expect(await status(jwt())).toBe(503);
    expect(() => status.access.assertContainerAccessConfigured()).toThrow("VYLINE_JWT_AUD");

    const both = await appWith({
      VYLINE_CF_ACCESS_TEAM_DOMAIN: "https://team.example",
      VYLINE_CF_ACCESS_AUD: "aud",
    });
    expect(await both(jwt())).toBe(503);
    expect(() => both.access.assertContainerAccessConfigured()).toThrow("together");
  });
});

/** 本物の入口 (index.ts) を子プロセスで動かし、同じ検証が全経路に掛かるかを見る。 */
test("a container starts with VYLINE_JWT_* and checks the call WebSocket too", () => {
  const script = `
    globalThis.fetch = async () => Response.json(${JSON.stringify({ keys: [ec.jwk] })});
    const { default: server } = await import(${JSON.stringify(join(import.meta.dir, "../index.ts"))});
    let upgrades = 0;
    const status = async (path, headers) => {
      const res = await server.fetch(new Request("http://vyline.test" + path, { headers }), {
        requestIP: () => ({ address: "127.0.0.1" }),
        upgrade: () => { upgrades++; return true; },
      });
      return res?.status ?? "upgraded";
    };
    const token = { "x-id-token": ${JSON.stringify(jwt())} };
    const other = { "x-id-token": ${JSON.stringify(jwt({ sub: "someone" }))} };
    const ws = { upgrade: "websocket" };
    const call = "/line/account-a/call/ws?sessionId=s";
    const results = [
      await status("/healthz", {}),
      await status("/api/auth/accounts", {}),
      await status("/api/auth/accounts", other),
      await status("/api/auth/accounts", token),
      await status(call, ws),
      await status(call, { ...ws, ...other }),
      upgrades,
      await status(call, { ...ws, ...token }),
    ];
    require("node:fs").writeFileSync("results.json", JSON.stringify(results));
    process.exit(0);
  `;
  const root = mkdtempSync(join(tmpdir(), "vyline-proxy-jwt-"));
  try {
    const result = Bun.spawnSync([process.execPath, "-e", script], {
      cwd: root,
      env: {
        ...process.env,
        ...ENV,
        VYLINE_JWT_JWKS_URL: JWKS,
        VYLINE_CF_ACCESS_TEAM_DOMAIN: "",
        VYLINE_CF_ACCESS_AUD: "",
        VYLINE_CONTAINER: "1",
        VYLINE_LAN_ACCESS: "false",
        VYLINE_DATA_DIR: root,
        VYLINE_STORAGE_DIR: join(root, "storage"),
        VYLINE_LOG_DIR: join(root, "logs"),
        VYLINE_TAILSCALE_SIDECAR: "off",
      },
      stdout: "ignore",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    const results: unknown = JSON.parse(readFileSync(join(root, "results.json"), "utf8"));
    expect(results).toEqual([200, 401, 401, 200, 401, 401, 0, "upgraded"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
