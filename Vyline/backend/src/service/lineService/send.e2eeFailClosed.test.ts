/**
 * lineService/send.e2eeFailClosed.test.ts — fail-closed 平文フォールバックの回帰テスト。
 *
 * E2EE が使えないとき、明示の allowPlain なしに黙って平文で送らないこと。
 * - 暗号化失敗時: PlainSendConfirmRequiredError を投げ、平文送信 RPC は呼ばれない
 * - allowPlain: true: 平文送信され `{ e2ee: false }` が返る
 * - noE2eePeers は TTL 付き: 期限切れでマークが消える（再プローブされる）
 * - グループ鍵再作成・欠落エラーの throw ポリシーは維持（平文に落とさない）
 *
 * talk/storage はスタブ。ネットワークは使わない。
 */

import { afterAll, describe, expect, mock, test } from "bun:test";

const MY_MID = `u${"0".repeat(32)}`;

// シナリオごとに差し替えるフェイク
let encryptError: Error | null = null;
let encryptCalls = 0;
let encryptedChunks = ["a"];
const sendErrors: Error[] = [];
let recreateError: Error | null = null;
let groupKeyError: Error | null = null;
const sentPlain: Array<Record<string, unknown>> = [];
const sentE2ee: Array<Record<string, unknown>> = [];

const client = {
  base: {
    profile: { mid: MY_MID },
    log: () => {},
    storage: {
      get: (_k: string) => Promise.resolve(null),
      set: (_k: string, _v: string) => Promise.resolve(),
      delete: (_k: string) => Promise.resolve(),
    },
    talk: {
      sendMessage: async (args: Record<string, unknown>) => {
        (args.e2ee ? sentE2ee : sentPlain).push(args);
        const error = sendErrors.shift();
        if (error) throw error;
        return {
          id: "m1",
          text: typeof args.text === "string" ? args.text : "",
          contentType: "NONE",
          contentMetadata: {},
          from: MY_MID,
          to: args.to,
        };
      },
      getE2EEPublicKeys: async () => [],
      getLastE2EEGroupSharedKey: async () => {
        if (groupKeyError) throw groupKeyError;
        return { groupKeyId: 55 };
      },
      determineMediaMessageFlow: async () => ({ flowMap: {}, cacheTtlMillis: 0 }),
    },
    obs: {
      uploadMediaByE2EE: async () => ({ id: "m2" }),
      uploadObjTalk: async () => ({ objId: "o1", objHash: "h1" }),
      uploadObjTalkBatch: async () => [{ objId: "o1" }],
    },
    e2ee: {
      decryptE2EEMessage: async () => {
        throw new Error("protocol fallback must not run in this test");
      },
    },
  },
};

mock.module("../../line/clientManager.js", () => ({
  getClient: () => client,
  requireClient: () => client,
  runSendRpc: (_accountId: string, fn: () => unknown) => fn(),
  runTalkFetchUrgent: (_accountId: string, fn: () => unknown) => fn(),
}));

const realProtocol = await import("@vyline-dev/protocol");
mock.module("@vyline-dev/protocol", () => ({
  ...realProtocol,
  // ensureValidE2EEIdentity はここではモックしない。bun:test の mock.module
  // は同一プロセスの全テストファイルに漏れるため、{} を返すスタブが
  // e2eeSelfKey.test.ts の recheck テスト（実関数が必要）を壊していた。
  // このファイルの送信テストは sender-key 回転パスに入らないため実関数で問題ない。
  ensureGroupKeyById: async () => {},
  recreateE2EEGroupKey: async () => {
    if (recreateError) throw recreateError;
  },
  encryptLetterSealingMessage: async () => {
    encryptCalls += 1;
    if (encryptError) throw encryptError;
    return { contentMetadata: {}, chunks: encryptedChunks };
  },
}));

mock.module("../../storage/chatStore.js", () => ({
  upsertMessages: async () => {},
  markMessageRevoked: async () => {},
  findStoredMessageById: async () => null,
}));
mock.module("../../storage/mediaStorage.js", () => ({
  writeMediaStorage: async () => {},
}));
mock.module("./runtime.js", () => ({
  assertChatUnlocked: async () => {},
  log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  requireClient: () => client,
  resolveMyMid: async () => MY_MID,
  withTimeout: (p: Promise<unknown>) => p,
}));
mock.module("./chatCache.js", () => ({
  chatsCache: { delete: () => {} },
  invalidateBoxCursorCache: () => {},
  invalidateMessageBoxesCache: () => {},
}));
mock.module("./contacts.js", () => ({
  fetchPremiumStatus: async () => ({ active: false }),
}));
mock.module("./groups.js", () => ({
  getBlockedContactIdsForSend: async () => [],
}));
mock.module("./messages.js", () => ({
  fetchMessagesInner: async () => [],
  logMessageAsync: () => {},
  mapDecodedRawToMessage: (raw: Record<string, unknown>) => ({
    id: String(raw?.id ?? "m1"),
    chatMid: "",
    text: typeof raw?.text === "string" ? raw.text : "",
    createdAt: Date.now(),
  }),
}));

const { sendLineEmoji, sendMedia, sendMediaBatch, sendMessage, sendSticker } =
  await import("./send.js");
const { e2eeChatCacheKey, markNoE2eePeer, noE2eePeers, PlainSendConfirmRequiredError } =
  await import("./e2ee.js");

afterAll(() => {
  mock.restore();
});

function resetScenario(): void {
  encryptError = null;
  encryptCalls = 0;
  encryptedChunks = ["a"];
  sendErrors.length = 0;
  recreateError = null;
  groupKeyError = null;
  sentPlain.length = 0;
  sentE2ee.length = 0;
}

describe("sendMessage — DM recipient-only retry", () => {
  const sizeError =
    "Request internal failed, sendMessage(/S4): E2EE_INVALID_PROTOCOL invalid chunk size";
  const dm = "u" + "a".repeat(32);

  test("retry keeps the first encrypted tuple, reply and metadata", async () => {
    resetScenario();
    encryptedChunks = Array.from({ length: 10 }, (_, i) => String(i));
    sendErrors.push(new Error(sizeError));
    const result = await sendMessage("acct-size", dm, "hello", {
      relatedMessageId: "123",
      mute: true,
      allowPlain: true,
    });
    expect(result.e2ee).toBe(true);
    expect(encryptCalls).toBe(1);
    expect(sentE2ee).toHaveLength(2);
    expect(sentE2ee[0]?.chunks).toHaveLength(10);
    expect(sentE2ee[1]).toEqual({ ...sentE2ee[0], chunks: ["0", "1", "2", "3", "4"] });
    expect(sentPlain).toHaveLength(0);
  });

  for (const [chat, count, reason] of [
    [dm, 10, "timeout"],
    [dm, 10, "E2EE_INVALID_PROTOCOL invalid metadata"],
    [dm, 5, sizeError],
    [dm, 11, sizeError],
    ["c" + "b".repeat(32), 10, sizeError],
  ] as const) {
    test(`no retry for ${chat[0]} with ${count} chunks after ${reason}`, async () => {
      resetScenario();
      encryptedChunks = Array(count).fill("a");
      sendErrors.push(new Error(reason));
      await expect(sendMessage("acct-size", chat, "hello")).rejects.toThrow();
      expect(sentE2ee).toHaveLength(1);
      expect(sentPlain).toHaveLength(0);
    });
  }

  test("a second size rejection stops after one retry", async () => {
    resetScenario();
    encryptedChunks = Array(15).fill("a");
    sendErrors.push(new Error(sizeError), new Error(sizeError));
    await expect(sendMessage("acct-size", dm, "hello")).rejects.toThrow();
    expect(sentE2ee).toHaveLength(2);
    expect(sentPlain).toHaveLength(0);
  });
});

describe("sendMessage — fail-closed plaintext fallback", () => {
  test("encrypt failure without allowPlain throws confirm error and sends nothing plain", async () => {
    resetScenario();
    const chatMid = `u${"1".repeat(32)}`;
    encryptError = new Error("Not support E2EE");
    try {
      await sendMessage("acct-fc1", chatMid, "hello");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PlainSendConfirmRequiredError);
      const plainErr = err as InstanceType<typeof PlainSendConfirmRequiredError>;
      expect(plainErr.code).toBe("E2EE_PLAIN_CONFIRM_REQUIRED");
      expect(plainErr.reason).toBe("encrypt-failed");
    }
    expect(sentPlain).toHaveLength(0);
    expect(sentE2ee).toHaveLength(0);
  });

  test("allowPlain: true sends plain and returns { e2ee: false }", async () => {
    resetScenario();
    const chatMid = `u${"2".repeat(32)}`;
    encryptError = new Error("Not support E2EE");
    const result = await sendMessage("acct-fc2", chatMid, "hello", { allowPlain: true });
    expect(result.e2ee).toBe(false);
    expect(result.message?.id).toBe("m1");
    expect(sentPlain).toHaveLength(1);
    expect(sentPlain[0]?.e2ee).toBe(false);
    expect(sentE2ee).toHaveLength(0);
  });

  test("known non-E2EE peer throws peer-no-e2ee without attempting encrypt", async () => {
    resetScenario();
    const chatMid = `u${"3".repeat(32)}`;
    markNoE2eePeer("acct-fc3", chatMid, new Error("Not support E2EE"));
    expect(noE2eePeers.has(e2eeChatCacheKey("acct-fc3", chatMid))).toBe(true);
    try {
      await sendMessage("acct-fc3", chatMid, "hello");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PlainSendConfirmRequiredError);
      expect((err as InstanceType<typeof PlainSendConfirmRequiredError>).reason).toBe(
        "peer-no-e2ee",
      );
    }
    expect(encryptCalls).toBe(0);
    expect(sentPlain).toHaveLength(0);
    // allowPlain なら平文で送れる
    const result = await sendMessage("acct-fc3", chatMid, "hello", { allowPlain: true });
    expect(result.e2ee).toBe(false);
    expect(sentPlain).toHaveLength(1);
  });

  test("noE2eePeers mark expires after TTL (re-probe)", async () => {
    resetScenario();
    const chatMid = `u${"4".repeat(32)}`;
    const key = e2eeChatCacheKey("acct-fc4", chatMid);
    markNoE2eePeer("acct-fc4", chatMid, new Error("NoE2EEKey"));
    expect(noE2eePeers.has(key)).toBe(true);
    // 既定 TTL 30 分を過ぎた時刻では消えている
    expect(noE2eePeers.has(key, Date.now() + 31 * 60_000)).toBe(false);
    expect(noE2eePeers.has(key)).toBe(true);
  });

  test("group key recreate error still throws (no plain fallback, throw policy kept)", async () => {
    resetScenario();
    const chatMid = `c${"5".repeat(32)}`;
    encryptError = new Error("E2EE_RECREATE_GROUP_KEY: old group key");
    recreateError = new Error("E2EE_RECREATE_GROUP_KEY: old group key");
    await expect(sendMessage("acct-fc5", chatMid, "hello")).rejects.toThrow(
      /E2EE_RECREATE_GROUP_KEY/,
    );
    await expect(sendMessage("acct-fc5", chatMid, "hello", { allowPlain: true })).rejects.toThrow(
      /E2EE_RECREATE_GROUP_KEY/,
    );
    // allowPlain でも平文には落とさない
    expect(sentPlain).toHaveLength(0);
  });

  test("server-disabled group throws server-disabled reason", async () => {
    resetScenario();
    const chatMid = `c${"6".repeat(32)}`;
    groupKeyError = new Error("E2EE_RETRY_PLAIN: member settings off");
    try {
      await sendMessage("acct-fc6", chatMid, "hello");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PlainSendConfirmRequiredError);
      expect((err as InstanceType<typeof PlainSendConfirmRequiredError>).reason).toBe(
        "server-disabled",
      );
    }
    expect(sentPlain).toHaveLength(0);
    // allowPlain なら平文で送れる
    const result = await sendMessage("acct-fc6", chatMid, "hello", { allowPlain: true });
    expect(result.e2ee).toBe(false);
    expect(sentPlain).toHaveLength(1);
  });

  test("E2EE success returns { e2ee: true }", async () => {
    resetScenario();
    const chatMid = `u${"7".repeat(32)}`;
    const result = await sendMessage("acct-fc7", chatMid, "hello");
    expect(result.e2ee).toBe(true);
    expect(result.message?.id).toBe("m1");
    expect(sentE2ee).toHaveLength(1);
    expect(sentPlain).toHaveLength(0);
  });
});

describe("相手の公開鍵が不正", () => {
  for (const allowPlain of [false, true]) {
    test(`平文にも落とさず止める (allowPlain: ${allowPlain})`, async () => {
      resetScenario();
      const chatMid = `u${"9".repeat(32)}`;
      const code = "E2EE_PEER_KEY_INVALID";
      encryptError = Object.assign(new Error(code), { code });
      const emoji = { packageId: "1", sticonId: "1", allowPlain };
      await expect(sendMessage("acct-fc9", chatMid, "hello", { allowPlain })).rejects.toBe(
        encryptError,
      );
      await expect(sendSticker("acct-fc9", chatMid, { allowPlain })).rejects.toBe(encryptError);
      await expect(sendLineEmoji("acct-fc9", chatMid, emoji)).rejects.toBe(encryptError);
      expect(encryptCalls).toBe(3);
      expect(sentPlain).toHaveLength(0);
      expect(sentE2ee).toHaveLength(0);
    });

    test(`グループのメディアも平文にせず止める (allowPlain: ${allowPlain})`, async () => {
      resetScenario();
      const code = "E2EE_PEER_KEY_INVALID";
      groupKeyError = Object.assign(new Error(code), { code });
      const single = sendMedia("acct-fc10", `c${"8".repeat(32)}`, "AA==", { allowPlain });
      await expect(single).rejects.toBe(groupKeyError);
      const items = [{ dataBase64: "AA==", mediaType: "image" as const }];
      const batch = sendMediaBatch("acct-fc10", `c${"9".repeat(32)}`, items, { allowPlain });
      await expect(batch).rejects.toBe(groupKeyError);
    });
  }
});

describe("sendSticker — fail-closed plaintext fallback", () => {
  test("encrypt failure without allowPlain throws confirm error and sends nothing plain", async () => {
    resetScenario();
    const chatMid = `u${"8".repeat(32)}`;
    encryptError = new Error("Not support E2EE");
    await expect(sendSticker("acct-fc8", chatMid, {})).rejects.toBeInstanceOf(
      PlainSendConfirmRequiredError,
    );
    expect(sentPlain).toHaveLength(0);
    const result = await sendSticker("acct-fc8", chatMid, { allowPlain: true });
    expect(result.e2ee).toBe(false);
    expect(sentPlain).toHaveLength(1);
  });
});
