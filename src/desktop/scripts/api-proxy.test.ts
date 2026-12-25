import { afterAll, expect, test } from "bun:test";
import { proxyApi } from "./api-proxy.ts";

const backend = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (req) =>
    Response.json({
      method: req.method,
      path: new URL(req.url).pathname + new URL(req.url).search,
      host: req.headers.get("host"),
      body: await req.text(),
    }),
});
const target = `http://127.0.0.1:${backend.port}`;
const front = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req) => proxyApi(req, target),
});
afterAll(() => Promise.all([front.stop(true), backend.stop(true)]));

test("prefix・クエリ・Host・本文をそのまま渡す", async () => {
  const res = await fetch(new URL("/api/settings?a=1", front.url), { method: "POST", body: "x" });
  expect(await res.json()).toEqual({
    method: "POST",
    path: "/api/settings?a=1",
    host: front.url.host,
    body: "x",
  });
});

test("知らない Host 名は中継しない", async () => {
  for (const [host, status] of [
    ["localhost", 200],
    ["app.localhost", 200],
    ["192.0.2.10", 200],
    ["[::1]", 200],
    ["example.com", 403],
    ["notlocalhost", 403],
  ] as const)
    expect((await proxyApi(new Request(`http://${host}/api/x`), target)).status).toBe(status);
});

test("backend が動いていなければ 502 を返す", async () => {
  const res = await proxyApi(new Request("http://localhost/api/x"), "http://127.0.0.1:1");
  expect(res.status).toBe(502);
});
