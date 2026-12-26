import { afterEach, beforeEach, expect, test } from "bun:test";
import { Hono } from "hono";
import { handoffRouter } from "../../../backend/api/handoff.js";
import { api } from "./client";

const MID = "u1234567890abcdef1234567890abcdef";
const previousFetch = globalThis.fetch;
const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const app = new Hono().route("/api/handoff", handoffRouter);
let sent: Request[];

function respond(handler: (request: Request) => Response | Promise<Response>) {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const request = new Request(`http://localhost${url}`, init);
    sent.push(request.clone());
    return handler(request);
  }) as typeof fetch;
}

beforeEach(() => {
  sent = [];
  const values = new Map([["vyline:subdevice-session", "session-token"]]);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
});

afterEach(() => {
  globalThis.fetch = previousFetch;
  if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

test("rpc は認証ヘッダと本文を backend のルートへ送る", async () => {
  respond((request) => app.request(request));
  expect(await api.handoff.import(MID, "AA==", "cancel")).toEqual({
    ok: false,
    error: "import cancelled",
  });
  expect(sent[0]!.method).toBe("POST");
  expect(new URL(sent[0]!.url).pathname).toBe(`/api/handoff/${MID}/import`);
  expect(sent[0]!.headers.get("authorization")).toBe("Bearer session-token");
  expect(sent[0]!.headers.get("x-vyline-installation-id")).toBeTruthy();
  expect(sent[0]!.headers.get("content-type")).toBe("application/json");
  expect(await sent[0]!.json()).toEqual({ archiveBase64: "AA==", mode: "cancel" });
});

test("ノート・アルバム・OpenChat の設定は、サーバーのエラーを例外にする", async () => {
  respond(() => Response.json({ ok: false, error: "LINE の失敗" }, { status: 500 }));
  for (const call of [
    () => api.line.notes.create(MID, { homeId: "c1", text: "下書き" }),
    () => api.line.albums.remove(MID, "a1", "c1"),
    () => api.line.squareEnable(MID),
  ])
    await expect(call()).rejects.toThrow("LINE の失敗");
});

test("rpc は個別のヘッダを足し、パスの引数をエンコードする", async () => {
  respond((request) => app.request(request));
  expect(await api.handoff.export("a/b")).toEqual({ ok: false, error: "mid: invalid account MID" });
  expect(new URL(sent[0]!.url).pathname).toBe("/api/handoff/a%2Fb/export");
  expect(sent[0]!.headers.get("x-vyline-platform")).toBe("desktop");
});

test("rpc は呼び出しごとの認証ヘッダを優先し、本文なしで送る", async () => {
  respond(() => Response.json({ ok: false, error: "unauthorized" }, { status: 401 }));
  expect(await api.subdevices.heartbeat("saved-token")).toEqual({
    ok: false,
    error: "unauthorized",
  });
  expect(sent[0]!.headers.get("authorization")).toBe("Bearer saved-token");
  expect(await sent[0]!.text()).toBe("");
});

test("rpc はクエリと ZIP の本文を送る", async () => {
  respond(() => Response.json({ ok: true, accountId: "a/b" }));
  await api.auth.deleteSession("a/b", { logout: true });
  await api.auth.deleteSession("a/b");
  expect(sent.map((request) => request.url)).toEqual([
    "http://localhost/api/auth/sessions/a%2Fb?logout=1",
    "http://localhost/api/auth/sessions/a%2Fb",
  ]);
  respond(() => Response.json({ error: "invalid zip" }, { status: 400 }));
  expect(await api.plugins.install(new Blob(["PK"]))).toEqual({ error: "invalid zip" });
  expect(sent[2]!.headers.get("content-type")).toBe("application/zip");
  expect(await sent[2]!.text()).toBe("PK");
});

test("rpc の通信エラーと壊れた応答は request と同じ文にする", async () => {
  respond(() => {
    throw new TypeError("fetch failed");
  });
  await expect(api.diagnostics.status(MID)).rejects.toThrow("Vyline backendに接続できません");
  respond(() => new Response("", { status: 502 }));
  await expect(api.diagnostics.status(MID)).rejects.toThrow("サーバーエラー HTTP 502");
  respond(() => new Response("<html>"));
  await expect(api.diagnostics.status(MID)).rejects.toThrow("サーバー応答を読み取れませんでした");
});

test("項目名と本文の間違いは型検査で分かる", async () => {
  respond(() => Response.json({ ok: true, status: { enabled: true } }));
  // @ts-expect-error 本文に無い値
  const result = await api.diagnostics.configure(MID, { level: "verbose" });
  if (!result.ok) throw new Error(result.error);
  expect(result.status.enabled).toBe(true);
  // @ts-expect-error 応答に無い項目
  expect(result.status.enable).toBeUndefined();
});
