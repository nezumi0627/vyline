import { expect, spyOn, test } from "bun:test";
import * as clientManager from "../line/clientManager.js";

const MID = "u11111111111111111111111111111111";

function fakeClient(label: string, calls: string[]) {
  return {
    base: { profile: { mid: MID } },
    liff: {
      issueView: async (request: { liffId: string; chatMid?: string }) => {
        calls.push(`${label}:${request.liffId}:${request.chatMid ?? ""}`);
        return { accessToken: `access-${label}`, idToken: `id-${label}` };
      },
    },
  } as never;
}

test("LIFF cache and inflight work are scoped to the VylineClient session", async () => {
  const calls: string[] = [];
  const clients = [
    fakeClient("cache-first", calls),
    fakeClient("cache-second", calls),
    fakeClient("inflight-first", calls),
    fakeClient("inflight-second", calls),
  ];
  const getClient = spyOn(clientManager, "getClient").mockImplementation(() => clients.shift());

  try {
    const liff = await import(`./liffFeatures.ts?session-cache=${crypto.randomUUID()}`);

    await liff.liffWarm("main", "poll", "c-shared-cache");
    await liff.liffWarm("main", "poll", "c-shared-cache");
    await Promise.all([
      liff.liffWarm("main", "schedule", "c-shared-inflight"),
      liff.liffWarm("main", "schedule", "c-shared-inflight"),
    ]);

    expect(calls.map((entry) => entry.split(":", 1)[0])).toEqual([
      "cache-first",
      "cache-second",
      "inflight-first",
      "inflight-second",
    ]);
  } finally {
    getClient.mockRestore();
  }
});

test("sticker LIFF credentials are scoped to the VylineClient session", async () => {
  const calls: string[] = [];
  const clients = [fakeClient("sticker-first", calls), fakeClient("sticker-second", calls)];
  const getClient = spyOn(clientManager, "getClient").mockImplementation(() => clients.shift());
  const authorizations: Array<string | null> = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation((async (_input, init) => {
    authorizations.push(new Headers(init?.headers).get("authorization"));
    return new Response("[]", { status: 200 });
  }) as typeof globalThis.fetch);

  try {
    const liff = await import(`./liffFeatures.ts?sticker-session=${crypto.randomUUID()}`);

    await liff.checkStickerGiftEligibility("main");
    await liff.checkStickerGiftEligibility("main");

    expect(calls.map((entry) => entry.split(":", 1)[0])).toEqual([
      "sticker-first",
      "sticker-second",
    ]);
    expect(authorizations).toEqual(["Bearer access-sticker-first", "Bearer access-sticker-second"]);
  } finally {
    fetch.mockRestore();
    getClient.mockRestore();
  }
});

test("LIFF request URLs encode path parameters instead of splicing them raw", async () => {
  const calls: string[] = [];
  const client = fakeClient("url-encode", calls);
  const getClient = spyOn(clientManager, "getClient").mockImplementation(() => client);
  const urls: string[] = [];
  const fetchMock = spyOn(globalThis, "fetch").mockImplementation((async (input) => {
    urls.push(String(input));
    return new Response("{}", { status: 200 });
  }) as typeof globalThis.fetch);

  try {
    const liff = await import(`./liffFeatures.ts?url-encode=${crypto.randomUUID()}`);

    await liff.ladderMembers("main", "c1/../x?y=1");
    await liff.scheduleEvent("main", "c1", "e1/2?z=3");
    await liff.pollQuestion("main", "c1", "q1/../..");

    expect(urls).toHaveLength(3);
    expect(urls[0]).toBe("https://w.line.me/ladder/user-api/v1/member/list/c1%2F..%2Fx%3Fy%3D1");
    expect(urls[1]).toBe("https://schedule-web.line.me/api/events/e1%2F2%3Fz%3D3");
    expect(urls[2]).toBe("https://w.line.me/poll/ajax/poll/question/q1%2F..%2F..");
  } finally {
    fetchMock.mockRestore();
    getClient.mockRestore();
  }
});

test("LIFF cached token is invalidated and reissued once on HTTP 401 or statusCode=401 payload", async () => {
  let issueCount = 0;
  const client = {
    base: { profile: { mid: MID } },
    liff: {
      issueView: async () => {
        issueCount += 1;
        return { accessToken: `tok-${issueCount}`, idToken: `id-${issueCount}` };
      },
    },
  } as never;
  const getClient = spyOn(clientManager, "getClient").mockReturnValue(client);
  const seenTokens: Array<string | null> = [];
  let fetchCount = 0;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (_input, init) => {
    fetchCount += 1;
    seenTokens.push(new Headers(init?.headers).get("x-liff-token"));
    if (fetchCount === 1) return new Response("expired", { status: 401 });
    if (fetchCount === 2) return new Response(JSON.stringify({ members: ["a"] }), { status: 200 });
    if (fetchCount === 3) {
      return new Response(JSON.stringify({ statusCode: 401, statusMessage: "expired" }), {
        status: 200,
      });
    }
    return new Response(JSON.stringify({ members: ["b"] }), { status: 200 });
  }) as typeof globalThis.fetch);

  try {
    const liff = await import(`./liffFeatures.ts?reissue=${crypto.randomUUID()}`);
    await liff.liffWarm("main", "ladder", "c-ladder");
    expect(issueCount).toBe(1);

    expect(await liff.ladderMembers("main", "c-ladder")).toEqual({ members: ["a"] });
    expect(issueCount).toBe(2);
    expect(seenTokens).toEqual(["Bearer tok-1", "Bearer tok-2"]);

    expect(await liff.ladderMembers("main", "c-ladder")).toEqual({ members: ["b"] });
    expect(issueCount).toBe(3);
    expect(seenTokens).toEqual(["Bearer tok-1", "Bearer tok-2", "Bearer tok-2", "Bearer tok-3"]);
  } finally {
    fetchSpy.mockRestore();
    getClient.mockRestore();
  }
});

test("LIFF non-401 HTTP errors do not retry 4 times and persistent 401 reissues only once", async () => {
  let issueCount = 0;
  const client = {
    base: { profile: { mid: MID } },
    liff: {
      issueView: async () => {
        issueCount += 1;
        return { accessToken: `tok-${issueCount}`, idToken: `id-${issueCount}` };
      },
    },
  } as never;
  const getClient = spyOn(clientManager, "getClient").mockReturnValue(client);
  let fetchCount = 0;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => {
    fetchCount += 1;
    return new Response("forbidden", { status: 403 });
  }) as unknown as typeof globalThis.fetch);

  try {
    const liff = await import(`./liffFeatures.ts?no-retry=${crypto.randomUUID()}`);
    await expect(liff.ladderMembers("main", "c-403")).rejects.toMatchObject({
      name: "LiffHttpStatusError",
      status: 403,
    });
    expect(fetchCount).toBe(1);

    fetchCount = 0;
    issueCount = 0;
    fetchSpy.mockImplementation((async () => {
      fetchCount += 1;
      return new Response("unauthorized", { status: 401 });
    }) as unknown as typeof globalThis.fetch);

    await expect(liff.ladderMembers("main", "c-401")).rejects.toMatchObject({
      name: "LiffHttpStatusError",
      status: 401,
    });
    expect(fetchCount).toBe(2);
    expect(issueCount).toBe(2);
  } finally {
    fetchSpy.mockRestore();
    getClient.mockRestore();
  }
});
