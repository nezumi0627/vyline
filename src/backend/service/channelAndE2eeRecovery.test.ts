import { expect, test } from "bun:test";
import { ALBUM_CHANNEL_ID, listAlbums } from "./albumService.js";
import { NOTE_CHANNEL_ID, listNotes } from "./noteService.js";
import {
  dmPubKeyCleared,
  isGroupKeyRecreateError,
  isMissingGroupKeyError,
  isRetryPlainError,
  isSenderKeyError,
  protocolErrorText,
} from "./lineService/e2ee.js";

function makeStructuredError(message: string, data: Record<string, unknown>): Error {
  return Object.assign(new Error(message), { name: "RequestError", data });
}

test("protocolErrorText は InternalError.data（直下およびネスト data.e）の数値復旧コード 5/83/98/99 をシンボルへ解決する", () => {
  const err83 = makeStructuredError("Request internal failed, sendMessage(/S4)", {
    code: 83,
  });
  expect(protocolErrorText(err83)).toContain("E2EE_UPDATE_SENDER_KEY");
  expect(isSenderKeyError(err83)).toBe(true);

  const err99Nested = makeStructuredError("Request internal failed, sendMessage(/S4)", {
    e: { code: 99, reason: "" },
  });
  expect(protocolErrorText(err99Nested)).toContain("E2EE_RECREATE_GROUP_KEY");
  expect(isGroupKeyRecreateError(err99Nested)).toBe(true);

  const err98 = makeStructuredError("Request internal failed, getLastE2EEGroupSharedKey(/S4)", {
    code: 98,
  });
  expect(isRetryPlainError(err98)).toBe(true);

  const err5 = makeStructuredError("Request internal failed, getLastE2EEGroupSharedKey(/S4)", {
    code: 5,
  });
  expect(isMissingGroupKeyError(err5)).toBe(true);
});

test("dmPubKeyCleared はクールダウン経過後に失効し、後から相手が鍵ローテーションした際のキャッシュ再掃除を妨げない", () => {
  const key = "acct-rot:u-peer";
  dmPubKeyCleared.set(key, true, { at: 1_000 });
  expect(dmPubKeyCleared.has(key, 30_000)).toBe(true);
  expect(dmPubKeyCleared.has(key, 61_500)).toBe(false);
  dmPubKeyCleared.delete(key);
});

test("albumService / noteService は protocol 側再発行済みエラーでは二重再発行せず、未再発行時はサービス層で1回再発行する", async () => {
  let protocolReissues = 0;
  const alreadyReissuedClient = {
    base: {
      profile: { mid: "u-self" },
      channelTokens: {
        reissue: async () => {
          protocolReissues += 1;
          return "unused";
        },
      },
      album: {
        list: async () => {
          const err = new Error("Album /api/v6/albums HTTP 401");
          Object.defineProperty(err, "channelTokenReissued", { value: true });
          throw err;
        },
      },
      timeline: {
        listPost: async () => {
          const res = { code: 401, message: "expired" };
          Object.defineProperty(res, "channelTokenReissued", { value: true });
          return res;
        },
      },
    },
  } as never;

  await expect(listAlbums(alreadyReissuedClient, { chatId: "c1" })).rejects.toThrow("HTTP 401");
  expect(await listNotes("acc", alreadyReissuedClient, "c1")).toEqual({
    code: 401,
    message: "expired",
  });
  expect(protocolReissues).toBe(0);

  const stubReissues: string[] = [];
  let stubAlbumCalls = 0;
  let stubNoteCalls = 0;
  const stubClient = {
    base: {
      profile: undefined as { mid: string } | undefined,
      talk: { getProfile: async () => ({ mid: "u-hydrated" }) },
      channelTokens: {
        reissue: async (id: string) => {
          stubReissues.push(id);
          return "fresh";
        },
      },
      album: {
        list: async () => {
          stubAlbumCalls += 1;
          if (stubAlbumCalls === 1) throw new Error("Album /api/v6/albums code=401: expired");
          return { code: 0, result: { albums: [] } };
        },
      },
      timeline: {
        listPost: async () => {
          stubNoteCalls += 1;
          if (stubNoteCalls === 1) return { code: 101002, message: "expired" };
          return { code: 0, result: { feeds: [] } };
        },
      },
    },
  } as never;

  expect(await listAlbums(stubClient, { chatId: "c1" })).toEqual({
    code: 0,
    result: { albums: [] },
  });
  expect(await listNotes("acc", stubClient, "c1")).toEqual({
    code: 0,
    result: { feeds: [] },
  });
  expect(stubReissues).toEqual([ALBUM_CHANNEL_ID, NOTE_CHANNEL_ID]);
});
