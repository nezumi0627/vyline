import { describe, expect, test } from "bun:test";
import { BaseClient } from "../core/mod.ts";
import { type NestedArray, Protocols, Thrift } from "../thrift/mod.ts";

describe("account RPC transport", () => {
  test("fetches profiles for three legacy-token accounts without sharing their connections", async () => {
    const tokensByConnection = new Map<number, string>();
    const wire = new Thrift();
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request, server) {
        await request.arrayBuffer();
        const port = server.requestIP(request)!.port;
        const token = request.headers.get("x-line-access")!;
        const previous = tokensByConnection.get(port);
        tokensByConnection.set(port, token);
        if (previous && previous !== token) return new Response(null, { status: 409 });
        const body = wire.writeThrift(
          [[12, 0, [[11, 1, `profile-${token}`]]]],
          "getProfile",
          Protocols[4],
        );
        return new Response(new Uint8Array(body), {
          headers: { "content-type": "application/x-thrift" },
        });
      },
    });

    try {
      for (let account = 1; account <= 3; account++) {
        const client = new BaseClient({
          device: "IOSIPAD",
          fetch: (request) => fetch(new Request(server.url.href, request)),
        });
        client.authToken = `opaque-account-${account}`;
        const profile = await client.talk.getProfile();
        expect(profile?.mid).toBe(`profile-opaque-account-${account}`);
      }
      expect(tokensByConnection.size).toBe(3);
    } finally {
      server.stop(true);
    }
  });

  test("reads QR login exceptions as SecondaryQrCodeException", async () => {
    const wire = new Thrift();
    const client = new BaseClient({
      device: "IOSIPAD",
      fetch: (async (request: Request) => {
        const { fname } = wire.readThrift(
          new Uint8Array(await request.arrayBuffer()),
          Protocols[4],
        )._info;
        const exception: NestedArray = [
          [
            12,
            1,
            [
              [8, 1, 100],
              [11, 2, "LINE からの理由"],
            ],
          ],
        ];
        return new Response(new Uint8Array(wire.writeThrift(exception, fname, Protocols[4])));
      }) as unknown as typeof fetch,
    });

    // 通常の要求と、長いポーリングの要求
    for (const rpc of [
      () => client.loginProcess.qrCodeLoginForSecure("synthetic-session", "synthetic-nonce"),
      () => client.loginProcess.checkQrCodeVerified("synthetic-session"),
    ]) {
      const error = await rpc().catch((err: unknown) => err as Error);
      expect(error).toMatchObject({
        data: { code: "INVALID_CONTEXT", alertMessage: "LINE からの理由" },
      });
      expect((error as Error).message).toEndWith(": INVALID_CONTEXT LINE からの理由");
    }

    // ほかの要求は TalkException のまま読む
    const talkError = await client.talk.getProfile().catch((err: unknown) => err);
    expect(talkError).toMatchObject({
      data: { code: "E2EE_GROUP_TOO_MANY_MEMBERS", reason: "LINE からの理由" },
    });
  });

  test("does not add HTTP/1 connection headers to shared headers used by HTTP/2 push", () => {
    const client = new BaseClient({ device: "IOSIPAD" });
    expect(client.request.getHeader()).not.toHaveProperty("connection");
  });

  test("emits RPC trace metadata without request, credential, or response payloads", async () => {
    const requestSecret = "request-verifier-secret";
    const headerSecret = "x-line-access-secret";
    const responseSecret = "response-verifier-secret";
    const wire = new Thrift();
    const responseBody = wire.writeThrift(
      [[12, 0, [[11, 1, responseSecret]]]],
      "loginZ",
      Protocols[4],
    );
    const logs: unknown[] = [];
    const client = new BaseClient({
      device: "IOSIPAD",
      fetch: async () => new Response(new Uint8Array(responseBody)),
    });
    client.on("log", (event) => logs.push(event));

    await client.request.request(
      [[11, 1, requestSecret]],
      "loginZ",
      4,
      false,
      "/api/v3p/rs",
      { "x-line-access": headerSecret },
    );

    const encoded = JSON.stringify(logs);
    expect(encoded).not.toContain(requestSecret);
    expect(encoded).not.toContain(headerSecret);
    expect(encoded).not.toContain(responseSecret);
    expect(encoded).not.toContain('"value"');
    expect(encoded).not.toContain('"headers"');
    expect(encoded).not.toContain('"body"');
    expect(encoded).not.toContain('"parsedBody"');
    expect(encoded).not.toContain('"res"');
    expect(encoded).toContain('"requestBytes"');
    expect(encoded).toContain('"responseBytes"');
  });
});
