import { expect, test } from "bun:test";
import { AccountSettingsPatchSchema } from "../service/accountSettingsSchema.js";
import { publicRouter } from "./public.js";
import { bffRouter, statusRouter } from "./routes.js";
import { bffSpec, publicSpec, publicSpecYaml } from "./spec.js";
import {
  createRouter,
  createRoute,
  fail,
  flag,
  integer,
  jsonBody,
  object,
  ok,
  oneOf,
  optional,
  required,
  success,
  z,
} from "./openapi.js";

type Spec = ReturnType<typeof bffSpec>;

const operations = (spec: Spec) =>
  Object.entries(spec.paths ?? {}).flatMap(([path, item]) =>
    Object.entries(item).map(([method, operation]) => ({
      key: `${method.toUpperCase()} ${path}`,
      ...(operation as { operationId?: string; summary?: string; tags?: string[] }),
    })),
  );

const registered = (...routers: Array<{ routes: Array<{ method: string; path: string }> }>) =>
  new Set(
    routers
      .flatMap((router) => router.routes)
      .filter(({ method }) => method !== "ALL")
      .map(({ method, path }) => `${method} ${path.replace(/:(\w+)/g, "{$1}")}`),
  );

test("画面用 API の仕様は、登録したルートと過不足が無い", () => {
  const documented = operations(bffSpec()).map(({ key }) => key);
  expect(documented.sort()).toEqual(
    // 通話 WebSocket は index.ts が Hono の外で受ける。
    [...registered(statusRouter, bffRouter), "GET /line/{accountId}/call/ws"].sort(),
  );
});

test("公開 API の仕様は、登録したルートと過不足が無い", () => {
  const documented = operations(publicSpec()).map(({ key }) => key);
  expect(documented.sort()).toEqual([...registered(publicRouter)].sort());
  expect(Bun.YAML.parse(publicSpecYaml())).toEqual(JSON.parse(JSON.stringify(publicSpec())));
});

test("アカウントの設定は、一部だけ・知らない項目・null を受け、項目を仕様に載せる", () => {
  const input: Record<string, unknown> = {
    notifications: { sounds: false, old: 1 },
    layout: null,
    unknown: { a: [1] },
  };
  expect<unknown>(AccountSettingsPatchSchema.parse(input)).toStrictEqual({
    notifications: input.notifications,
    unknown: input.unknown,
  });
  expect(AccountSettingsPatchSchema.safeParse({ layout: { initialTab: 1 } }).success).toBe(false);
  const { privacy } = AccountSettingsPatchSchema.parse({
    privacy: { includeMessageTextInLogs: true },
  });
  expect(privacy?.includeMessageTextInLogs).toBe(false);
  expect(JSON.stringify(bffSpec())).toContain('"tokenRefreshLeadSeconds"');
});

test.each([
  ["画面用 API", bffSpec],
  ["公開 API", publicSpec],
])("%s の操作は、重複しない operationId と概要を持つ", (_, spec) => {
  const all = operations(spec());
  const ids = all.map(({ operationId }) => operationId);
  expect(ids.filter((id, index) => !id || ids.indexOf(id) !== index)).toEqual([]);
  expect(all.filter(({ summary }) => !summary)).toEqual([]);
});

test("画面用 API のタグには、どれも説明がある", () => {
  const described = new Set(bffSpec().tags?.map(({ name }) => name));
  const used = new Set(operations(bffSpec()).flatMap(({ tags }) => tags ?? ["(タグなし)"]));
  expect([...used].filter((tag) => !described.has(tag))).toEqual([]);
});

const received: unknown[] = [];
const router = createRouter().openapi(
  createRoute({
    method: "post",
    path: "/{id}",
    middleware: async (c, next) =>
      c.req.header("authorization") ? next() : fail(c, 401, "unauthorized"),
    request: {
      params: z.object({ id: z.string() }),
      query: object({ on: flag(), limit: integer(30) }),
      body: jsonBody({
        password: required(),
        name: optional(z.string()),
        kind: oneOf(["a", "b"]),
      }),
    },
    responses: { 200: ok("結果") },
  }),
  (c) => {
    received.push({ query: c.req.valid("query"), body: c.req.valid("json") });
    return success(c);
  },
);
const post = (body: string, { query = "", headers = { authorization: "x" } as HeadersInit } = {}) =>
  router.request(`/1${query}`, { method: "POST", headers, body: new TextEncoder().encode(body) });

test("本文の検査は、ルートの認証の後に走る", async () => {
  expect((await post("{", { headers: {} })).status).toBe(401);
  expect((await post("{}", { headers: {} })).status).toBe(401);
});

test("検査で落ちると、値を載せずに 400 を返す", async () => {
  const response = await post(JSON.stringify({ password: "p", name: { secret: "hunter2" } }));
  expect(response.status).toBe(400);
  const text = await response.text();
  expect(JSON.parse(text)).toEqual({ ok: false, error: expect.stringMatching(/^name: /) });
  expect(text).not.toContain("hunter2");
  for (const body of ["", "null", "[]"]) expect((await post(body)).status).toBe(400);
  expect((await post(JSON.stringify({ password: "" }))).status).toBe(400);
  expect((await post(JSON.stringify({ password: "p" }), { query: "?limit=x" })).status).toBe(400);
});

test("Content-Type が無い本文・null・空文字・知らないキーを受ける", async () => {
  received.length = 0;
  const body = { password: "p", name: null, kind: "", extra: 1 };
  expect((await post(JSON.stringify(body), { query: "?on=1&limit=5&extra=1" })).status).toBe(200);
  // `null` はキーごと落とす。`undefined` が残ると、後で重ねる既定値を消してしまう。
  expect(received).toStrictEqual([
    { query: { on: true, limit: 5, extra: "1" }, body: { password: "p", extra: 1 } },
  ]);
});
