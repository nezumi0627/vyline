/**
 * lineService/send.e2eeFailClosed.test.ts — fail-closed 平文フォールバックの回帰テスト。
 *
 * E2EE が使えないとき、明示の allowPlain なしに黙って平文で送らないこと。
 * - 暗号化失敗時: PlainSendConfirmRequiredError を投げ、平文送信 RPC は呼ばれない
 * - allowPlain: "unsupported": 相手が非対応か、サーバー側で無効なときだけ平文送信される
 * - 送信 RPC の接続エラーと送信制限は、平文で送り直さない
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
let recreateError: Error | null = null;
let groupKeyError: Error | null = null;
/** 暗号化した送信の RPC が返すエラー */
let sendError: Error | null = null;
let mediaError: Error | null = null;
let peerSpecVersion = 2;
/** 鍵を記録済みの相手 */
let pinnedMid = "";
let comboCreates = 0;
let plainUploads = 0;
const sentPlain: Array<Record<string, unknown>> = [];
const sentE2ee: Array<Record<string, unknown>> = [];

const client = {
  base: {
    profile: { mid: MY_MID },
    log: () => {},
    storage: {
      get: async (key: string) =>
        pinnedMid && key === `e2eePeerPins:${pinnedMid}`
          ? JSON.stringify({ mid: pinnedMid, keyId: 1, pubKeyB64: "AA==", fingerprint: "f" })
          : null,
      set: (_k: string, _v: string) => Promise.resolve(),
      delete: (_k: string) => Promise.resolve(),
    },
    talk: {
      sendMessage: async (args: Record<string, unknown>) => {
        (args.e2ee ? sentE2ee : sentPlain).push(args);
        if (args.e2ee && sendError) throw sendError;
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
      negotiateE2EEPublicKey: async () => ({ specVersion: peerSpecVersion }),
      getLastE2EEGroupSharedKey: async () => {
        if (groupKeyError) throw groupKeyError;
        return { groupKeyId: 55 };
      },
      determineMediaMessageFlow: async () => ({ flowMap: {}, cacheTtlMillis: 0 }),
    },
    obs: {
      uploadMediaByE2EE: async () => {
        if (mediaError) throw mediaError;
        return { id: "m2" };
      },
      uploadObjTalk: async () => {
        plainUploads += 1;
        return { objId: "o1", objHash: "h1" };
      },
      uploadObjTalkBatch: async (_to: string, items: unknown[]) => {
        plainUploads += 1;
        return items.map((_, i) => ({ objId: `o${i + 1}` }));
      },
    },
    shop: {
      createCombinationSticker: async () => {
        comboCreates += 1;
        return { id: `combo${comboCreates}` };
      },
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
    return { contentMetadata: {}, chunks: ["a"] };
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
  fetchMessagesInner: async () => [{ id: "o1" }, { id: "o2" }],
  logMessageAsync: () => {},
  mapDecodedRawToMessage: (raw: Record<string, unknown>) => ({
    id: String(raw?.id ?? "m1"),
    chatMid: "",
    text: typeof raw?.text === "string" ? raw.text : "",
    createdAt: Date.now(),
  }),
}));

const {
  sendCombinationSticker,
  sendLineEmoji,
  sendMedia,
  sendMediaBatch,
  sendMessage,
  sendSticker,
} = await import("./send.js");
const { e2eeChatCacheKey, markNoE2eePeer, noE2eePeers, PlainSendConfirmRequiredError } =
  await import("./e2ee.js");

afterAll(() => {
  mock.restore();
});

function resetScenario(): void {
  encryptError = null;
  encryptCalls = 0;
  recreateError = null;
  groupKeyError = null;
  sendError = null;
  mediaError = null;
  peerSpecVersion = 2;
  pinnedMid = "";
  comboCreates = 0;
  plainUploads = 0;
  sentPlain.length = 0;
  sentE2ee.length = 0;
}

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
      expect(plainErr.reason).toBe("peer-no-e2ee");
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
    markNoE2eePeer("acct-fc4", chatMid, new Error("Not support E2EE"));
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

type SendOpts = { allowPlain?: boolean | "unsupported" };
const COMBO = [{ packageId: "1", stickerId: "2" }];
const senders = {
  テキスト: (acct: string, mid: string, opts: SendOpts) => sendMessage(acct, mid, "hello", opts),
  スタンプ: (acct: string, mid: string, opts: SendOpts) => sendSticker(acct, mid, opts),
  絵文字: (acct: string, mid: string, opts: SendOpts) =>
    sendLineEmoji(acct, mid, { packageId: "1", sticonId: "1", ...opts }),
  組み合わせスタンプ: (acct: string, mid: string, opts: SendOpts) =>
    sendCombinationSticker(acct, mid, COMBO, opts),
};
const UNSUPPORTED = { allowPlain: "unsupported" } as const;

for (const [index, [name, send]] of Object.entries(senders).entries()) {
  const acct = `acct-reason-${index}`;
  const peer = (n: number) => `u${String(n).repeat(32)}`;

  describe(`${name} — 理由ごとの平文フォールバック`, () => {
    test("非対応の相手には、最初の送信から 1 回の要求で平文で送る", async () => {
      resetScenario();
      encryptError = new Error("Not support E2EE: peer");
      expect((await send(acct, peer(1), UNSUPPORTED)).e2ee).toBe(false);
      expect(sentE2ee).toHaveLength(0);
      expect(sentPlain).toHaveLength(1);
    });

    test("許可が無ければ、最初の送信でも peer-no-e2ee を返す", async () => {
      resetScenario();
      encryptError = new Error("Not support E2EE: peer");
      await expect(send(acct, peer(2), {})).rejects.toMatchObject({ reason: "peer-no-e2ee" });
      expect(sentPlain).toHaveLength(0);
    });

    test("サーバーが平文を指示したら server-disabled として平文で送る", async () => {
      resetScenario();
      sendError = new Error("E2EE_RETRY_PLAIN: member settings off");
      expect((await send(acct, peer(3), UNSUPPORTED)).e2ee).toBe(false);
      expect(sentPlain).toHaveLength(1);
      expect(noE2eePeers.get(e2eeChatCacheKey(acct, peer(3)))).toBe("server-disabled");
    });

    test("自分の鍵が無いだけなら相手を非対応とせず、確認なしの平文にもしない", async () => {
      resetScenario();
      encryptError = new Error("NoE2EEKey: local self key not found for me");
      for (let i = 0; i < 2; i++) {
        await expect(send(acct, peer(4), UNSUPPORTED)).rejects.toMatchObject({
          reason: "encrypt-failed",
        });
      }
      expect(noE2eePeers.has(e2eeChatCacheKey(acct, peer(4)))).toBe(false);
      expect(sentPlain).toHaveLength(0);
      // 確認した後だけ平文で送る
      expect((await send(acct, peer(4), { allowPlain: true })).e2ee).toBe(false);
      expect(sentPlain).toHaveLength(1);
      // 確認は次の送信に引き継がない
      await expect(send(acct, peer(4), UNSUPPORTED)).rejects.toMatchObject({
        reason: "encrypt-failed",
      });
    });

    test("自分の鍵が無くても、相手が非対応だと分かれば平文で送る", async () => {
      resetScenario();
      encryptError = new Error("NoE2EEKey: local self key not found for me");
      peerSpecVersion = -1;
      expect((await send(acct, peer(6), UNSUPPORTED)).e2ee).toBe(false);
      expect(sentPlain).toHaveLength(1);
    });

    test("鍵を記録済みの相手が非対応と返ったら、確認を求める", async () => {
      resetScenario();
      pinnedMid = peer(7 + index).replace(/^u./, "ue");
      encryptError = new Error("Not support E2EE: peer");
      // 2 回目は、非対応の相手として覚えた後の経路を通る
      for (let i = 0; i < 2; i++) {
        await expect(send(acct, pinnedMid, UNSUPPORTED)).rejects.toMatchObject({
          reason: "encrypt-failed",
        });
      }
      expect(sentPlain).toHaveLength(0);
      expect((await send(acct, pinnedMid, { allowPlain: true })).e2ee).toBe(false);
    });

    test("鍵を記録済みでも、サーバー側で無効なら平文で送る", async () => {
      resetScenario();
      pinnedMid = peer(7 + index).replace(/^u./, "uf");
      sendError = new Error("E2EE_RETRY_PLAIN: member settings off");
      expect((await send(acct, pinnedMid, UNSUPPORTED)).e2ee).toBe(false);
    });

    for (const [label, error] of [
      ["接続エラー", new Error("read ECONNRESET")],
      ["タイムアウト", new DOMException("The operation timed out.", "TimeoutError")],
      ["送信制限", new Error("Request internal failed, sendMessage(/S4): ABUSE_BLOCK")],
    ] as const) {
      test(`送信 RPC の${label}は、平文を許可していても送り直さない`, async () => {
        for (const allowPlain of [undefined, "unsupported", true] as const) {
          resetScenario();
          sendError = error;
          await expect(send(acct, peer(5), allowPlain ? { allowPlain } : {})).rejects.toBe(error);
          expect(sentE2ee).toHaveLength(1);
          expect(sentPlain).toHaveLength(0);
        }
      });
    }
  });
}

describe("グループのメンバー 1 人の鍵が無いとき", () => {
  test("グループ全体を非対応とはみなさない", async () => {
    resetScenario();
    const chatMid = `c${"a".repeat(32)}`;
    encryptError = new Error("Not support E2EE: member");
    await expect(sendMessage("acct-g1", chatMid, "hello", UNSUPPORTED)).rejects.toMatchObject({
      reason: "encrypt-failed",
    });
    expect(noE2eePeers.has(e2eeChatCacheKey("acct-g1", chatMid))).toBe(false);
    expect(sentPlain).toHaveLength(0);
  });
});

describe("組み合わせスタンプの作成", () => {
  test("平文の可否が決まるまで作らず、送るときに 1 回だけ作る", async () => {
    resetScenario();
    const chatMid = `u${"b".repeat(32)}`;
    encryptError = new Error("NoE2EEKey: local self key not found for me");
    await expect(
      sendCombinationSticker("acct-combo", chatMid, COMBO, UNSUPPORTED),
    ).rejects.toMatchObject({ reason: "encrypt-failed" });
    expect(comboCreates).toBe(0);
    await sendCombinationSticker("acct-combo", chatMid, COMBO, { allowPlain: true });
    expect(comboCreates).toBe(1);
    expect(sentPlain[0]?.contentMetadata).toEqual({ CSSTKID: "combo1" });
  });

  test("送信 RPC が平文を指示しても、作るのは 1 回", async () => {
    resetScenario();
    sendError = new Error("E2EE_RETRY_PLAIN");
    await sendCombinationSticker("acct-combo", `u${"c".repeat(32)}`, COMBO, UNSUPPORTED);
    expect(sentPlain).toHaveLength(1);
    expect(comboCreates).toBe(1);
  });
});

describe("送信者鍵の作り直し", () => {
  test("直らなければ、確認後の再送ではもう一度作り直さない", async () => {
    resetScenario();
    const chatMid = `u${"d".repeat(32)}`;
    encryptError = new Error("E2EE_UPDATE_SENDER_KEY: invalid sender key");
    await expect(sendMessage("acct-rot", chatMid, "hello", UNSUPPORTED)).rejects.toMatchObject({
      reason: "encrypt-failed",
    });
    expect(encryptCalls).toBe(2);
    const result = await sendMessage("acct-rot", chatMid, "hello", { allowPlain: true });
    expect(result.e2ee).toBe(false);
    expect(encryptCalls).toBe(3);
  });
});

describe("メディアの平文フォールバック", () => {
  const stackError = () => Object.assign(new Error("peer"), { name: "Not support E2EE" });
  const image = { dataBase64: "AA==", mediaType: "image" as const };

  test("非対応の相手には最初から平文で送り、メッセージの ID を返す", async () => {
    resetScenario();
    mediaError = stackError();
    const mid = `u${"e".repeat(32)}`;
    expect(await sendMedia("acct-media", mid, "AA==", UNSUPPORTED)).toEqual({
      e2ee: false,
      messageId: "o1",
    });
    expect(plainUploads).toBe(1);
  });

  test("許可が無ければ peer-no-e2ee を返して送らない", async () => {
    resetScenario();
    mediaError = stackError();
    const sent = sendMedia("acct-media", `u${"f".repeat(32)}`, "AA==", {});
    await expect(sent).rejects.toMatchObject({ reason: "peer-no-e2ee" });
    expect(plainUploads).toBe(0);
  });

  test("アップロードの接続エラーは平文で送り直さない", async () => {
    resetScenario();
    mediaError = new Error("read ECONNRESET");
    const sent = sendMedia("acct-media", `u${"1".repeat(32)}`, "AA==", { allowPlain: true });
    await expect(sent).rejects.toBe(mediaError);
    expect(plainUploads).toBe(0);
  });

  test("複数画像は、対応している相手なら確認を求め、非対応の相手ならそのまま送る", async () => {
    resetScenario();
    const items = [image, image];
    const supported = sendMediaBatch("acct-batch", `u${"2".repeat(32)}`, items, UNSUPPORTED);
    await expect(supported).rejects.toMatchObject({ reason: "multi-image" });
    expect(plainUploads).toBe(0);

    peerSpecVersion = -1;
    const mid = `u${"3".repeat(32)}`;
    expect(await sendMediaBatch("acct-batch", mid, items, UNSUPPORTED)).toEqual({
      count: 2,
      e2ee: false,
      messageIds: ["o1", "o2"],
    });
    expect(plainUploads).toBe(1);
  });
});

describe("メディアで自分の鍵が無いとき", () => {
  const image = { dataBase64: "AA==", mediaType: "image" as const };
  const noSelfKey = () => Object.assign(new Error("key has not been saved"), { name: "NoE2EEKey" });
  const mediaSenders = {
    画像: (mid: string, opts: SendOpts) => sendMedia("acct-self", mid, "AA==", opts),
    動画: (mid: string, opts: SendOpts) =>
      sendMedia("acct-self", mid, "AA==", { mediaType: "video", ...opts }),
    音声: (mid: string, opts: SendOpts) =>
      sendMedia("acct-self", mid, "AA==", { mediaType: "audio", ...opts }),
    一括送信の画像1枚: (mid: string, opts: SendOpts) =>
      sendMediaBatch("acct-self", mid, [image], opts),
  };
  for (const [index, [name, send]] of Object.entries(mediaSenders).entries()) {
    const mid = (n: number) => `u${n}${String(index).repeat(31)}`;

    test(`${name}: 相手が対応していれば確認を求め、確認後に平文で送る`, async () => {
      resetScenario();
      mediaError = noSelfKey();
      await expect(send(mid(1), UNSUPPORTED)).rejects.toMatchObject({ reason: "encrypt-failed" });
      expect(plainUploads).toBe(0);
      expect((await send(mid(1), { allowPlain: true })).e2ee).toBe(false);
      expect(plainUploads).toBe(1);
    });

    test(`${name}: 相手が非対応なら確認なしで平文で送る`, async () => {
      resetScenario();
      mediaError = noSelfKey();
      peerSpecVersion = -1;
      expect((await send(mid(2), UNSUPPORTED)).e2ee).toBe(false);
      expect(plainUploads).toBe(1);
    });
  }
});
