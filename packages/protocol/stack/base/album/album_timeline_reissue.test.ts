import { expect, test } from "bun:test";
import { ALBUM_CHANNEL_ID, Album } from "./mod.ts";
import { Timeline } from "../timeline/mod.ts";

function makeAlbumFixture(responses: Array<() => Response>) {
  const calls: string[] = [];
  const requests: Array<{ url: string; headers: Headers; method: string }> = [];
  let tokenSeq = 1;
  const client = {
    profile: undefined as { mid: string } | undefined,
    authToken: "auth-tok",
    request: {
      endpoint: "legy-jp.line-apps.com",
      userAgent: "LINE/26.12.1",
      systemType: "IOSIPAD\t26.12.1\tiPadOS\t26.1",
      getHeader: (method = "POST") => ({
        Host: "legy-jp.line-apps.com",
        accept: "application/x-thrift",
        "content-type": "application/x-thrift",
        "x-lhm": method,
        "x-line-application": "IOSIPAD\t26.12.1\tiPadOS\t26.1",
        "user-agent": "LINE/26.12.1",
      }),
    },
    talk: {
      getProfile: async () => {
        calls.push("getProfile");
        return { mid: "u-hydrated" };
      },
    },
    channelTokens: {
      get: async (id: string) => {
        calls.push(`get:${id}`);
        return `tok-${tokenSeq}`;
      },
      reissue: async (id: string, approve?: boolean) => {
        tokenSeq += 1;
        calls.push(`reissue:${id}:${Boolean(approve)}`);
        return `tok-${tokenSeq}`;
      },
    },
    fetch: async (url: string, init?: RequestInit) => {
      requests.push({
        url,
        headers: new Headers(init?.headers),
        method: init?.method ?? "GET",
      });
      const next = responses.shift();
      if (!next) throw new Error("unexpected extra fetch");
      return next();
    },
  };
  return { client, album: new Album(client as never), timeline: new Timeline(client as never), calls, requests };
}

test("Album.list / photos は HTTP 401 および JSON code=401 / 101002 でチャネルトークンを1回再発行して成功する", async () => {
  const f1 = makeAlbumFixture([
    () => new Response("unauthorized", { status: 401 }),
    () =>
      new Response(JSON.stringify({ code: 0, result: { albums: [{ albumId: "a1", chatId: "c1" }] } }), {
        status: 200,
      }),
  ]);
  const res1 = await f1.album.list({ chatId: "c1" });
  expect(res1.result?.albums[0]?.albumId).toBe("a1");
  expect(f1.calls).toEqual(["getProfile", `get:${ALBUM_CHANNEL_ID}`, `reissue:${ALBUM_CHANNEL_ID}:true`]);
  expect(f1.requests[0]?.headers.get("x-line-channeltoken")).toBe("tok-1");
  expect(f1.requests[1]?.headers.get("x-line-channeltoken")).toBe("tok-2");

  const f2 = makeAlbumFixture([
    () => new Response(JSON.stringify({ code: 101002, message: "expired token" }), { status: 200 }),
    () => new Response(JSON.stringify({ code: 0, result: { photos: [] } }), { status: 200 }),
  ]);
  const res2 = await f2.album.photos({ chatId: "c1", albumId: "99" });
  expect(res2.result?.photos).toEqual([]);
  expect(f2.calls).toEqual(["getProfile", `get:${ALBUM_CHANNEL_ID}`, `reissue:${ALBUM_CHANNEL_ID}:true`]);
});

test("Album.upload / download は OBS 向けに Host・x-thrift ヘッダを除去し 401 / x-lc=401 で1回だけ再発行する", async () => {
  const f = makeAlbumFixture([
    () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    () => new Response("", { status: 200, headers: { "x-lc": "401" } }),
    () => new Response("", { status: 201, headers: { "x-obs-oid": "oid-up" } }),
  ]);

  await f.album.download({ chatId: "c1", albumId: "10", oid: "oid-dl" });
  expect(f.requests[0]?.headers.get("host")).toBeNull();
  expect(f.requests[0]?.headers.get("accept")).toBeNull();
  expect(f.requests[0]?.headers.get("content-type")).toBeNull();
  expect(f.requests[0]?.headers.get("x-lhm")).toBeNull();

  const uploaded = await f.album.upload({
    chatId: "c1",
    albumId: "10",
    oid: "oid-up",
    data: new Blob(["img"], { type: "image/jpeg" }),
  });
  expect(uploaded).toEqual({ oid: "oid-up" });
  expect(f.calls).toEqual([
    `get:${ALBUM_CHANNEL_ID}`,
    `get:${ALBUM_CHANNEL_ID}`,
    `reissue:${ALBUM_CHANNEL_ID}:true`,
  ]);
  expect(f.requests[1]?.headers.get("x-line-channeltoken")).toBe("tok-1");
  expect(f.requests[2]?.headers.get("x-line-channeltoken")).toBe("tok-2");
  expect(f.requests[1]?.headers.get("host")).toBeNull();
  expect(f.requests[1]?.headers.get("content-type")).toBe("application/octet-stream");
});

test("Timeline (Note) は JSON code=401 / HTTP 401 / OBS 401 でノート用チャネルトークンを1回再発行して再試行する", async () => {
  const f = makeAlbumFixture([
    () => new Response(JSON.stringify({ code: 401, message: "token expired" }), { status: 200 }),
    () => new Response(JSON.stringify({ code: 0, message: "ok", result: { feeds: [] } }), { status: 200 }),
    () => new Response("", { status: 401 }),
    () => new Response("", { status: 201, headers: { "x-obs-hash": "h1" } }),
  ]);

  const list = await f.timeline.listPost({ homeId: "c1" });
  expect(list.code).toBe(0);
  const media = await f.timeline.uploadNoteMedia("image", new Blob(["abc"], { type: "image/jpeg" }));
  expect(media.objHash).toBe("h1");
  expect(f.calls).toEqual([
    "getProfile",
    "get:1341209850",
    "reissue:1341209850:true",
    "get:1341209850",
    "reissue:1341209850:true",
  ]);
  expect(f.requests[0]?.headers.get("x-line-channeltoken")).toBe("tok-1");
  expect(f.requests[1]?.headers.get("x-line-channeltoken")).toBe("tok-2");
  expect(f.requests[2]?.headers.get("x-line-channeltoken")).toBe("tok-2");
  expect(f.requests[3]?.headers.get("x-line-channeltoken")).toBe("tok-3");
});

test("Timeline (Note) は HTTP 200 でも code が 0 以外なら例外にする", async () => {
  const f = makeAlbumFixture([
    () => Response.json({ code: 403, message: "not allowed" }),
    () => Response.json({ code: 401, message: "expired" }),
    () => Response.json({ code: 401, message: "expired" }),
    () => Response.json({ result: {} }),
  ]);
  await expect(f.timeline.createPost({ homeId: "c1", text: "t" })).rejects.toThrow("Timeline code=403: not allowed");
  expect(f.requests).toHaveLength(1);
  await expect(f.timeline.listPost({ homeId: "c1" })).rejects.toMatchObject({ channelTokenReissued: true });
  expect(f.requests).toHaveLength(3);
  expect(await f.timeline.listPost({ homeId: "c1" })).toEqual({ result: {} });
});
