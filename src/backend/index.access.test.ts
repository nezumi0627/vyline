/**
 * サーバーの入口 (index.ts) が、接続元と認証情報に応じて守るかを確かめる。
 * LAN モードかどうかは読み込み時の環境変数で決まるため、子プロセスで動かす。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";

if (process.env.VYLINE_ACCESS_TEST_CHILD !== "1") {
  test("server access control runs in an isolated process", async () => {
    const root = mkdtempSync(join(tmpdir(), "vyline-access-"));
    try {
      const child = Bun.spawn([process.execPath, "test", fileURLToPath(import.meta.url)], {
        cwd: root,
        env: {
          ...process.env,
          VYLINE_ACCESS_TEST_CHILD: "1",
          VYLINE_LAN_ACCESS: "true",
          VYLINE_DATA_DIR: root,
          VYLINE_STORAGE_DIR: join(root, "storage"),
          VYLINE_LOG_DIR: join(root, "logs"),
          VYLINE_API_ADMIN_SECRET: "admin-secret",
          // 手元の .env の設定を持ち込まない
          VYLINE_CF_ACCESS_TEAM_DOMAIN: "",
          VYLINE_CF_ACCESS_AUD: "",
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
      expect(stderr).toContain("0 fail");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
} else {
  globalThis.fetch = (async () => {
    throw new Error("no network in access tests");
  }) as unknown as typeof fetch;

  const { default: server } = await import("./index.js");
  const { completePairing, createPairing, setSubdeviceBlocked } =
    await import("./storage/subdeviceStore.js");
  const { createToken } = await import("./storage/apiTokenStore.js");

  let upgrades = 0;
  const request = async (
    address: string,
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: unknown; text?: string } = {},
  ) => {
    const response = await server.fetch(
      new Request(`http://vyline.test${path}`, {
        method: init.method ?? "GET",
        headers: { "content-type": "application/json", ...init.headers },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        ...(init.text ? { body: init.text } : {}),
      }),
      {
        requestIP: () => ({ address }),
        upgrade: () => {
          upgrades++;
          return true;
        },
      } as unknown as Bun.Server<never>,
    );
    return response;
  };
  const remote = (path: string, init?: Parameters<typeof request>[2]) =>
    request("192.168.0.20", path, init);
  const local = (path: string, init?: Parameters<typeof request>[2]) =>
    request("127.0.0.1", path, init);

  const pair = async (accountId: string) => {
    const installationId = crypto.randomUUID();
    const { token } = await createPairing(accountId);
    const paired = await completePairing(token, accountId, "ios", installationId);
    return {
      id: paired!.device.id,
      headers: {
        authorization: `Bearer ${paired!.sessionToken}`,
        "x-vyline-installation-id": installationId,
      },
    };
  };

  describe("a LAN client without a paired session", () => {
    test.each([
      ["GET", "/api/line/account-a/getProfile", 401],
      ["GET", "/api/line/account-a/events/stream", 401],
      ["GET", "/api/auth/accounts", 401],
      ["GET", "/api/auth/token/account-a", 403],
      ["POST", "/api/auth/login/token", 403],
      ["GET", "/api/debug/accounts", 403],
      ["GET", "/api/plugins", 401],
      ["GET", "/metrics", 403],
    ])("%s %s is refused with %d", async (method, path, status) => {
      expect((await remote(path, { method })).status).toBe(status);
    });

    test("cannot pass itself off as the local machine with a header", async () => {
      const headers = { "x-vyline-local-request": "1" };
      expect((await remote("/metrics", { headers })).status).toBe(403);
      expect((await remote("/api/auth/accounts", { headers })).status).toBe(401);
    });
  });

  test("the local machine is not asked for a session", async () => {
    expect((await local("/metrics")).status).toBe(200);
    expect((await local("/api/auth/accounts")).status).toBe(200);
    expect((await local("/api/plugins")).status).toBe(200);
  });

  describe("a paired device", () => {
    test("reaches its own account only", async () => {
      const { headers } = await pair("account-a");
      // ゲートを通ると一覧の処理まで進み、未ログインのエラーになる
      const own = await remote("/api/line/account-a/getMessageBoxes", { headers });
      expect(await own.json()).toMatchObject({ error: "not logged in" });
      const other = await remote("/api/line/account-b/getMessageBoxes", { headers });
      expect(other.status).toBe(403);
      expect(await other.json()).toMatchObject({ error: "subdevice account mismatch" });
    });

    test("cannot read tokens, log in, manage devices or plugins", async () => {
      const { headers } = await pair("account-a");
      const refused = [
        await remote("/api/auth/token/account-a", { headers }),
        await remote("/api/auth/login/token", { method: "POST", headers }),
        await remote("/api/auth/subdevices", { headers }),
        await remote("/api/plugins", { headers }),
        await remote("/api/line/account-a/proxy", { method: "POST", headers }),
      ];
      expect(refused.map((r) => r.status)).toEqual([403, 403, 403, 403, 403]);
    });

    test("loses access when blocked, or when the session is used from another device", async () => {
      const { id, headers } = await pair("account-a");
      expect((await remote("/api/auth/accounts", { headers })).status).toBe(200);

      const stolen = { ...headers, "x-vyline-installation-id": crypto.randomUUID() };
      expect((await remote("/api/auth/accounts", { headers: stolen })).status).toBe(401);

      await setSubdeviceBlocked(id, true);
      expect((await remote("/api/auth/accounts", { headers })).status).toBe(401);
    });
  });

  test("a bad body is examined only after access is granted", async () => {
    const post = (
      send: typeof remote,
      path: string,
      headers: Record<string, string>,
      text: string,
    ) => send(path, { method: "POST", headers, text });
    const { headers } = await pair("account-a");
    const reader = (await createToken("reader", ["account-a"], ["read"])).token!;
    const writer = (await createToken("writer", ["account-a"], ["write"])).token!;
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
    const line = "/api/line/account-a/sendMessage";
    const pairing = "/api/auth/subdevices/pairing";
    const open = "/v1/accounts/account-a/sendMessage/chat";
    for (const text of ["{", "null", "{}", ""]) {
      const statuses = [
        await post(remote, line, {}, text),
        await post(remote, pairing, headers, text),
        await post(remote, open, bearer("vyl_unknown"), text),
        await post(remote, open, bearer(reader), text),
        await post(remote, "/v1/tokens", bearer("wrong"), text),
        await post(remote, line, headers, text),
        await post(remote, open, bearer(writer), text),
        await post(local, line, {}, text),
      ].map((response) => response.status);
      expect(statuses).toEqual([401, 403, 401, 403, 401, 400, 400, 400]);
    }
  });

  test("the call WebSocket applies the same rules outside the router", async () => {
    const { headers } = await pair("account-a");
    const ws = {
      upgrade: "websocket",
      origin: "http://vyline.test",
      host: "vyline.test",
    };
    const path = (account: string) => `/line/${account}/call/ws?sessionId=s`;
    expect((await remote(path("account-a"), { headers: ws })).status).toBe(401);
    expect((await remote(path("account-b"), { headers: { ...ws, ...headers } })).status).toBe(403);
    const foreign = { ...ws, ...headers, origin: "http://other.test" };
    expect((await remote(path("account-a"), { headers: foreign })).status).toBe(403);
    expect(upgrades).toBe(0);
    await remote(path("account-a"), { headers: { ...ws, ...headers } });
    expect(upgrades).toBe(1);
  });

  // 上のテストは upgrade を差し替えているため、本物の接続はここで確かめる。
  test("the call WebSocket connects on a real server", async () => {
    const real = Bun.serve({ ...server, port: 0, hostname: "127.0.0.1" });
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${real.port}/line/account-a/call/ws?sessionId=none`);
      let opened = false;
      ws.onopen = () => {
        opened = true;
      };
      const closed = await new Promise<CloseEvent>((resolve) => {
        ws.onclose = resolve;
      });
      // つながった後、通話の処理が知らない sessionId として閉じる。
      expect({ opened, code: closed.code }).toEqual({ opened: true, code: 4403 });
    } finally {
      await real.stop(true);
    }
  });

  describe("the public API", () => {
    const send = (token: string, account = "account-a") =>
      remote(`/v1/accounts/${account}/sendMessage/chat`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: { text: "hi" },
      });

    test("checks the token, its scope and its accounts before sending", async () => {
      const reader = (await createToken("reader", ["account-a"], ["read"])).token!;
      const writer = (await createToken("writer", ["account-a"], ["write"])).token!;
      expect((await send("vyl_unknown")).status).toBe(401);
      expect((await send(reader)).status).toBe(403);
      expect((await send(writer, "account-b")).status).toBe(403);
      // 権限を満たすと送信処理まで進み、未ログインとして 404 になる
      expect((await send(writer)).status).toBe(404);
    });

    test("limits how often one token can call it", async () => {
      const token = (await createToken("busy", ["account-a"], ["read"])).token!;
      const other = (await createToken("calm", ["account-a"], ["read"])).token!;
      const list = (t: string) =>
        remote("/v1/accounts", { headers: { authorization: `Bearer ${t}` } });
      for (let i = 0; i < 300; i++) expect((await list(token)).status).toBe(200);
      const limited = await list(token);
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      expect((await list(other)).status).toBe(200);
    });

    test("issues tokens only to the administrator", async () => {
      const create = (secret: string) =>
        remote("/v1/tokens", {
          method: "POST",
          headers: { authorization: `Bearer ${secret}` },
          body: { name: "new", accountIds: ["account-a"] },
        });
      expect((await create("wrong")).status).toBe(401);
      expect((await create("admin-secret")).status).toBe(201);
    });
  });
}
