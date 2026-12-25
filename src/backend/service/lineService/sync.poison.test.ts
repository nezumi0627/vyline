import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const testRoot = await mkdtemp(join(tmpdir(), "vyline-sync-poison-"));
process.env.VYLINE_DATA_DIR = join(testRoot, "data");
process.env.VYLINE_OPS_POISON_THRESHOLD = "3";

const clientManager = await import("../../line/clientManager.js");
const chatStore = await import("../../storage/chatStore.js");
const messages = await import("./messages.js");
const { processFetchedOperations } = await import("./sync.js");
const { isOpQuarantined, opKeyOf } = await import("./opQuarantine.js");

// 完了を待てないログ書き込みが、後片付けと競合しないようにする
const logMessage = spyOn(messages, "logMessageAsync").mockImplementation(() => undefined);

afterAll(async () => {
  logMessage.mockRestore();
  await rm(testRoot, { recursive: true, force: true });
});

const SELF_MID = "u00000000000000000000000000000self";

function fakeClient() {
  return spyOn(clientManager, "getClient").mockReturnValue({
    base: { profile: { mid: SELF_MID } },
  } as never);
}

function poisonMessageOp(revision: number, messageId: string) {
  return {
    type: "RECEIVE_MESSAGE",
    revision,
    message: {
      id: messageId,
      from: "u-sender-x",
      to: SELF_MID,
      text: "hello",
      contentType: "NONE",
      createdTime: 1_700_000_000_000,
    },
  };
}

const readOp = (revision: number, chatMid: string) => ({
  type: "NOTIFIED_READ_MESSAGE",
  revision,
  param1: chatMid,
});

describe("processFetchedOperations poison-op recovery", () => {
  test("stalls while failures are transient, then quarantines and completes the batch", async () => {
    const accountId = "sync-poison-main";
    const getClient = fakeClient();
    const upsert = spyOn(chatStore, "upsertMessages").mockRejectedValue(
      new Error("sqlite write failed"),
    );
    try {
      const poison = poisonMessageOp(101, "m-poison-1");
      const read = readOp(102, "c-chat-1");
      const commits: unknown[][] = [];
      const afterProcessed = async (events: readonly unknown[]) => {
        commits.push([...events]);
        return undefined;
      };

      // 1-2 回目: op が失敗し、バッチは中断（commit は呼ばれない）
      await expect(
        processFetchedOperations(accountId, [poison, read], afterProcessed),
      ).rejects.toThrow("sqlite write failed");
      await expect(
        processFetchedOperations(accountId, [poison, read], afterProcessed),
      ).rejects.toThrow("sqlite write failed");
      expect(commits.length).toBe(0);
      expect(isOpQuarantined(accountId, opKeyOf(poison))).toBe(false);

      // 3 回目: 閾値到達 → poison op を退避し、後続の read op は処理されて commit される
      await processFetchedOperations(accountId, [poison, read], afterProcessed);
      expect(isOpQuarantined(accountId, opKeyOf(poison))).toBe(true);
      expect(commits.length).toBe(1);
      expect(commits[0]).toEqual([{ kind: "read", chatMid: "c-chat-1" }]);
    } finally {
      upsert.mockRestore();
      getClient.mockRestore();
    }
  });

  test("skips a quarantined op without retrying it on the next refetch", async () => {
    const accountId = "sync-poison-skip";
    const getClient = fakeClient();
    let upsertCalls = 0;
    const upsert = spyOn(chatStore, "upsertMessages").mockImplementation(async () => {
      upsertCalls += 1;
      throw new Error("sqlite write failed");
    });
    try {
      const poison = poisonMessageOp(111, "m-poison-2");
      for (let i = 0; i < 3; i++) {
        await processFetchedOperations(accountId, [poison]).catch(() => undefined);
      }
      expect(isOpQuarantined(accountId, opKeyOf(poison))).toBe(true);
      expect(upsertCalls).toBe(3);

      // 退避後の再送では処理自体を試みない
      await processFetchedOperations(accountId, [poison]);
      expect(upsertCalls).toBe(3);
    } finally {
      upsert.mockRestore();
      getClient.mockRestore();
    }
  });

  test("recovers when a previously failing op succeeds again before the threshold", async () => {
    const accountId = "sync-poison-recover";
    const getClient = fakeClient();
    let failing = true;
    const upsert = spyOn(chatStore, "upsertMessages").mockImplementation(async () => {
      if (failing) throw new Error("transient failure");
    });
    try {
      const op = poisonMessageOp(121, "m-flaky-1");
      const commits: unknown[][] = [];
      const afterProcessed = async (events: readonly unknown[]) => {
        commits.push([...events]);
        return undefined;
      };

      await expect(processFetchedOperations(accountId, [op], afterProcessed)).rejects.toThrow(
        "transient failure",
      );
      await expect(processFetchedOperations(accountId, [op], afterProcessed)).rejects.toThrow(
        "transient failure",
      );

      failing = false;
      await processFetchedOperations(accountId, [op], afterProcessed);

      // 回復した op は退避されず、通常どおり commit される
      expect(isOpQuarantined(accountId, opKeyOf(op))).toBe(false);
      expect(commits.length).toBe(1);
      expect((commits[0]?.[0] as { kind: string } | undefined)?.kind).toBe("message");

      // カウンタはリセット済み: 再度の連続失敗は 1 から数え直す
      failing = true;
      await expect(processFetchedOperations(accountId, [op])).rejects.toThrow("transient failure");
      expect(isOpQuarantined(accountId, opKeyOf(op))).toBe(false);
    } finally {
      upsert.mockRestore();
      getClient.mockRestore();
    }
  });
});
