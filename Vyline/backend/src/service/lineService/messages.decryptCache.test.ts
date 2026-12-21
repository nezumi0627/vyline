// 同じ履歴を取得し直すたびに E2EE を復号し直さないことの回帰テスト。
// 復号し直すと、鍵の準備 RPC と認証失敗時の鍵の再取得が取得のたびに起きる。
import { afterAll, afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const previousDataDir = process.env.VYLINE_DATA_DIR;
const testRoot = await mkdtemp(join(tmpdir(), "vyline-decrypt-cache-"));
process.env.VYLINE_DATA_DIR = join(testRoot, "data");

const clientManager = await import("../../line/clientManager.js");
const protocol = await import("@vyline/protocol");
const e2ee = await import("./e2ee.js");
const { clearRegisteredAccountCaches } = await import("./cache.js");
const { clearDecryptedMessageCache } = await import("./decryptCache.js");
const { decryptMessageBatchWithKeys } = await import("./messages.js");

const SELF_MID = "u00000000000000000000000000000self";
const PEER_MID = "u0000000000000000000000000000peer";

const restores: Array<{ mockRestore(): void }> = [];

afterEach(() => {
  for (const spy of restores.splice(0)) spy.mockRestore();
  setSystemTime();
});

afterAll(async () => {
  if (previousDataDir === undefined) {
    // biome-ignore lint/performance/noDelete: テスト後始末
    delete process.env.VYLINE_DATA_DIR;
  } else process.env.VYLINE_DATA_DIR = previousDataDir;
  await rm(testRoot, { recursive: true, force: true });
});

function encrypted(id: string, cipher: string, partial: Record<string, unknown> = {}) {
  return {
    id,
    from: PEER_MID,
    to: SELF_MID,
    text: null,
    contentType: 0,
    contentMetadata: { e2eeVersion: "2" },
    createdTime: 1_700_000_000_000,
    chunks: [
      new Uint8Array([1]),
      new TextEncoder().encode(cipher),
      new Uint8Array([2]),
      new Uint8Array([0, 0, 0, 7]),
      new Uint8Array([0, 0, 0, 9]),
    ],
    ...partial,
  };
}

function setup(accountId: string) {
  clearRegisteredAccountCaches(accountId);
  restores.push(
    spyOn(clientManager, "getClient").mockReturnValue({
      base: { profile: { mid: SELF_MID } },
    } as never),
  );
  const prefetch = spyOn(protocol, "prefetchDmPeerKeysForMessages").mockResolvedValue(
    undefined as never,
  );
  restores.push(prefetch);
  // 本物と同じく、引数をその場で書き換えてから新しいオブジェクトを返す (chunks は残す)
  const decrypt = spyOn(e2ee, "decryptE2EEMessageSafe").mockImplementation(
    async (_client, _accountId, _chatMid, msg: Record<string, unknown>) => {
      msg.contentType = "NONE";
      const meta = msg.contentMetadata as Record<string, string>;
      const plain = new TextDecoder().decode((msg.chunks as Uint8Array[])[1]);
      return { ...msg, text: `plain:${plain}`, contentMetadata: { ...meta, decrypted: "1" } };
    },
  );
  restores.push(decrypt);
  return { prefetch, decrypt };
}

const opts = { prepareIdentity: false, prepareGroupKey: false, myMid: SELF_MID };

describe("decryptMessageBatchWithKeys の復号結果の再利用", () => {
  test("同じ暗号文は 2 回目の取得で復号せず、鍵の準備もしない", async () => {
    const accountId = "decrypt-cache-same";
    const { prefetch, decrypt } = setup(accountId);

    const first = await decryptMessageBatchWithKeys(
      accountId,
      PEER_MID,
      [encrypted("1", "hello")],
      opts,
    );
    expect(first[0]?.text).toBe("plain:hello");
    expect(decrypt).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledTimes(1);

    const second = await decryptMessageBatchWithKeys(
      accountId,
      PEER_MID,
      [encrypted("1", "hello")],
      opts,
    );
    expect(second[0]).toEqual(first[0]);
    expect(second[0]?.contentType).toBe("NONE");
    expect(second[0]?.contentMetadata).toEqual({ e2eeVersion: "2", decrypted: "1" });
    expect(decrypt).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledTimes(1);
  });

  test("グループでも 2 回目はメッセージごとの鍵の準備をしない", async () => {
    const accountId = "decrypt-cache-group";
    const { decrypt } = setup(accountId);
    const group = "c0000000000000000000000000000group";
    restores.push(spyOn(e2ee, "ensureGroupE2EEKey").mockResolvedValue(undefined as never));
    restores.push(spyOn(protocol, "ensureGroupKeyById").mockResolvedValue(undefined as never));
    restores.push(spyOn(protocol, "patchGroupKeyLookup").mockReturnValue(undefined as never));
    const prepare = spyOn(protocol, "prepareGroupKeysForMessages").mockResolvedValue({
      prepared: 0,
      failed: 0,
    } as never);
    restores.push(prepare);
    const groupOpts = { prepareIdentity: false, myMid: SELF_MID };

    await decryptMessageBatchWithKeys(
      accountId,
      group,
      [encrypted("1", "hi", { to: group })],
      groupOpts,
    );
    const second = await decryptMessageBatchWithKeys(
      accountId,
      group,
      [encrypted("1", "hi", { to: group })],
      groupOpts,
    );
    expect(second[0]?.text).toBe("plain:hi");
    expect(decrypt).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  test("復号しても本文が変わらなかった結果は覚えない", async () => {
    const accountId = "decrypt-cache-unchanged";
    const { decrypt } = setup(accountId);
    // protocol へのフォールバックは NONE・LOCATION 以外を、新しいオブジェクトにしただけで返す
    decrypt.mockImplementationOnce(async (_c, _a, _m, msg) => ({ ...msg }));
    const image = { contentType: 1 };

    await decryptMessageBatchWithKeys(accountId, PEER_MID, [encrypted("1", "hello", image)], opts);
    const second = await decryptMessageBatchWithKeys(
      accountId,
      PEER_MID,
      [encrypted("1", "hello", image)],
      opts,
    );
    expect(second[0]?.text).toBe("plain:hello");
    expect(decrypt).toHaveBeenCalledTimes(2);
  });

  test("protocol へのフォールバックが引数の本文を書き換えても覚える", async () => {
    const accountId = "decrypt-cache-in-place";
    const { decrypt } = setup(accountId);
    // protocol の decryptE2EEMessage は引数の text を書き換え、e2ee.ts は { ...msg, ...decrypted } で返す
    decrypt.mockImplementationOnce(async (_c, _a, _m, msg: Record<string, unknown>) => {
      msg.contentType = "NONE";
      msg.text = "plain:hello";
      return { ...msg };
    });

    await decryptMessageBatchWithKeys(accountId, PEER_MID, [encrypted("1", "hello")], opts);
    const second = await decryptMessageBatchWithKeys(
      accountId,
      PEER_MID,
      [encrypted("1", "hello")],
      opts,
    );
    expect(second[0]?.text).toBe("plain:hello");
    expect(decrypt).toHaveBeenCalledTimes(1);
  });

  test("raw のメタデータが変わったら復号し直す", async () => {
    const accountId = "decrypt-cache-meta";
    const { decrypt } = setup(accountId);

    await decryptMessageBatchWithKeys(accountId, PEER_MID, [encrypted("1", "hello")], opts);
    await decryptMessageBatchWithKeys(
      accountId,
      PEER_MID,
      [encrypted("1", "hello", { contentMetadata: { e2eeVersion: "2", UNSENT: "1" } })],
      opts,
    );
    expect(decrypt).toHaveBeenCalledTimes(2);
  });

  test("既読数やリアクションは取得し直した値を使う", async () => {
    const accountId = "decrypt-cache-fresh-fields";
    setup(accountId);

    await decryptMessageBatchWithKeys(
      accountId,
      PEER_MID,
      [encrypted("1", "hello", { readCount: 1, reactions: [] })],
      opts,
    );
    const reactions = [{ fromUserMid: PEER_MID, reactionType: { predefinedReactionType: 2 } }];
    const second = await decryptMessageBatchWithKeys(
      accountId,
      PEER_MID,
      [encrypted("1", "hello", { readCount: 3, reactions })],
      opts,
    );
    expect(second[0]?.readCount).toBe(3);
    expect(second[0]?.reactions).toEqual(reactions);
  });

  test("暗号文が変わったら復号し直す", async () => {
    const accountId = "decrypt-cache-changed";
    const { decrypt } = setup(accountId);

    await decryptMessageBatchWithKeys(accountId, PEER_MID, [encrypted("1", "hello")], opts);
    const second = await decryptMessageBatchWithKeys(
      accountId,
      PEER_MID,
      [encrypted("1", "edited")],
      opts,
    );
    expect(second[0]?.text).toBe("plain:edited");
    expect(decrypt).toHaveBeenCalledTimes(2);
  });

  test("復号できなかったメッセージは覚えず、次の取得でまた試す", async () => {
    const accountId = "decrypt-cache-failed";
    const { decrypt } = setup(accountId);
    decrypt.mockImplementationOnce(async (_c, _a, _m, msg) => msg);

    const first = await decryptMessageBatchWithKeys(
      accountId,
      PEER_MID,
      [encrypted("1", "hello")],
      opts,
    );
    expect(first[0]?.text).toBeNull();
    const second = await decryptMessageBatchWithKeys(
      accountId,
      PEER_MID,
      [encrypted("1", "hello")],
      opts,
    );
    expect(second[0]?.text).toBe("plain:hello");
    expect(decrypt).toHaveBeenCalledTimes(2);
  });

  test("アカウントのキャッシュを解放したら復号し直す", async () => {
    const accountId = "decrypt-cache-clear";
    const { decrypt } = setup(accountId);

    await decryptMessageBatchWithKeys(accountId, PEER_MID, [encrypted("1", "hello")], opts);
    clearRegisteredAccountCaches(accountId);
    await decryptMessageBatchWithKeys(accountId, PEER_MID, [encrypted("1", "hello")], opts);
    expect(decrypt).toHaveBeenCalledTimes(2);
  });

  test("TTL(10 分)を過ぎたら復号し直す — ヒットしても TTL は延びない (M8/L10)", async () => {
    const accountId = "decrypt-cache-ttl";
    const { decrypt } = setup(accountId);
    const t0 = 1_800_000_000_000;
    setSystemTime(new Date(t0));

    await decryptMessageBatchWithKeys(accountId, PEER_MID, [encrypted("1", "hello")], opts);
    expect(decrypt).toHaveBeenCalledTimes(1);

    // TTL 内の再取得はヒットするが、TTL の起点は延びない
    setSystemTime(new Date(t0 + 9 * 60_000));
    const second = await decryptMessageBatchWithKeys(
      accountId,
      PEER_MID,
      [encrypted("1", "hello")],
      opts,
    );
    expect(second[0]?.text).toBe("plain:hello");
    expect(decrypt).toHaveBeenCalledTimes(1);

    // 初回復号から 10 分を過ぎたら、直前にヒットしていても復号し直す
    setSystemTime(new Date(t0 + 11 * 60_000));
    const third = await decryptMessageBatchWithKeys(
      accountId,
      PEER_MID,
      [encrypted("1", "hello")],
      opts,
    );
    expect(third[0]?.text).toBe("plain:hello");
    expect(decrypt).toHaveBeenCalledTimes(2);
  });

  test("送信者鍵 ID だけ変わっても復号し直す (L9)", async () => {
    const accountId = "decrypt-cache-keyid";
    const { decrypt } = setup(accountId);

    await decryptMessageBatchWithKeys(accountId, PEER_MID, [encrypted("1", "hello")], opts);
    const rekeyed = encrypted("1", "hello", {
      chunks: [
        new Uint8Array([1]),
        new TextEncoder().encode("hello"),
        new Uint8Array([2]),
        new Uint8Array([0, 0, 0, 8]),
        new Uint8Array([0, 0, 0, 9]),
      ],
    });
    const second = await decryptMessageBatchWithKeys(accountId, PEER_MID, [rekeyed], opts);
    expect(second[0]?.text).toBe("plain:hello");
    expect(decrypt).toHaveBeenCalledTimes(2);
  });

  test("チャットの復号キャッシュを消したらそのチャットだけ復号し直す (M9)", async () => {
    const accountId = "decrypt-cache-clear-chat";
    const { decrypt } = setup(accountId);
    const chatB = "u0000000000000000000000000000other";

    await decryptMessageBatchWithKeys(accountId, PEER_MID, [encrypted("1", "hello")], opts);
    await decryptMessageBatchWithKeys(accountId, chatB, [encrypted("1", "hello")], opts);
    expect(decrypt).toHaveBeenCalledTimes(2);

    clearDecryptedMessageCache(accountId, PEER_MID);
    await decryptMessageBatchWithKeys(accountId, PEER_MID, [encrypted("1", "hello")], opts);
    await decryptMessageBatchWithKeys(accountId, chatB, [encrypted("1", "hello")], opts);
    expect(decrypt).toHaveBeenCalledTimes(3);
  });
});
