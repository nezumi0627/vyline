// フォローアップ #497: リアクション op の再取得に関する回帰テスト。
// - 対象メッセージが最新50件より古い場合、再取得がそのメッセージを含むまで遡ること。
// - 取得中に届いたリアクション op が捨てられず、完了後に再取得されること。
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const testRoot = await mkdtemp(join(tmpdir(), "vyline-sync-reaction-"));
process.env.VYLINE_DATA_DIR = join(testRoot, "data");

const clientManager = await import("../../line/clientManager.js");
const messagesMod = await import("./messages.js");
const { detachFetchOps, processFetchedOperations } = await import("./sync.js");

afterAll(async () => {
  await rm(testRoot, { recursive: true, force: true });
});

const SELF_MID = "u00000000000000000000000000000self";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeClient() {
  return spyOn(clientManager, "getClient").mockReturnValue({
    base: { profile: { mid: SELF_MID } },
  } as never);
}

function reactionOp(revision: number, messageId: string, chatMid: string) {
  return { type: "SEND_REACTION", revision, param1: messageId, param2: chatMid };
}

describe("reaction refetch covers the reacted message", () => {
  test("最新50件より古い対象メッセージまでページを遡って再取得する", async () => {
    const accountId = "sync-reaction-old";
    const getClient = fakeClient();
    const calls: Array<{
      beforeMessageId: string | undefined;
      beforeDeliveredTime: number | undefined;
    }> = [];
    const fetch = spyOn(messagesMod, "fetchMessages").mockImplementation(
      async (_accountId, _chatMid, _limit, opts) => {
        calls.push({
          beforeMessageId: opts?.beforeMessageId,
          beforeDeliveredTime: opts?.beforeDeliveredTime,
        });
        // 200 件のチャットを想定し、最新から 50 件ずつ返す（排他的アンカー）。
        const all = Array.from({ length: 200 }, (_, i) => 200 - i);
        let start = 0;
        if (opts?.beforeMessageId) start = all.indexOf(Number(opts.beforeMessageId)) + 1;
        return all.slice(start, start + 50).map((id) => ({
          id: String(id),
          from: "u-peer",
          to: "c-chat-1",
          text: "x",
          contentType: "NONE",
          createdTime: 1000 + id,
          isMyMessage: false,
        })) as never;
      },
    );
    try {
      // 対象 "100" は最新 50 件（200..151）にも次の 50 件（150..101）にも無い
      await processFetchedOperations(accountId, [reactionOp(201, "100", "c-chat-1")]);
      await sleep(1800);
      expect(calls.length).toBe(3);
      expect(calls[0]?.beforeMessageId).toBeUndefined();
      expect(calls[1]?.beforeMessageId).toBe("151");
      expect(calls[1]?.beforeDeliveredTime).toBe(1151);
      expect(calls[2]?.beforeMessageId).toBe("101");
      expect(calls[2]?.beforeDeliveredTime).toBe(1101);
    } finally {
      fetch.mockRestore();
      getClient.mockRestore();
    }
  });

  test("detachFetchOps でデバウンス待機中の再取得は発火しない", async () => {
    const accountId = "sync-reaction-detach";
    const getClient = fakeClient();
    let callCount = 0;
    const fetch = spyOn(messagesMod, "fetchMessages").mockImplementation(async () => {
      callCount += 1;
      return [] as never;
    });
    try {
      await processFetchedOperations(accountId, [reactionOp(221, "m-detach", "c-chat-3")]);
      // 1.5s デバウンスのタイマーが発火する前に切り離す。
      detachFetchOps(accountId);
      await sleep(1800);
      expect(callCount).toBe(0);
    } finally {
      fetch.mockRestore();
      getClient.mockRestore();
    }
  });

  test("取得中に届いたリアクションは完了後に再取得される", async () => {
    const accountId = "sync-reaction-race";
    const getClient = fakeClient();
    let resolveFirst!: (value: never[]) => void;
    const firstFetch = new Promise<never[]>((resolve) => {
      resolveFirst = resolve;
    });
    let callCount = 0;
    const fetch = spyOn(messagesMod, "fetchMessages").mockImplementation(async () => {
      callCount += 1;
      if (callCount === 1) return firstFetch as never;
      return [] as never;
    });
    try {
      await processFetchedOperations(accountId, [reactionOp(211, "m-first", "c-chat-2")]);
      await sleep(1800);
      expect(callCount).toBe(1);

      // 1 回目の取得が終わらないうちに 2 件目のリアクション op が届く
      await processFetchedOperations(accountId, [reactionOp(212, "m-second", "c-chat-2")]);
      resolveFirst([]);
      await sleep(1800);
      expect(callCount).toBe(2);
    } finally {
      fetch.mockRestore();
      getClient.mockRestore();
    }
  });
});
