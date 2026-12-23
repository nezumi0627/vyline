import { assert, assertEquals } from "@vyline-dev/protocol/stack/assert";
import { test } from "bun:test";
import { Buffer } from "node:buffer";
import { E2EE } from "./mod.ts";

/**
 * グループ復号の自己鍵ピン留めテスト。
 *
 * 自分が送ったグループメッセージの復号では、envelope の senderKeyId に対応する
 * 自己鍵を by-id で引く必要がある (鍵ローテ後の履歴は mid 既定の最新鍵では開かない)。
 * 以前は呼び出し側 (vyline backend) が `e2eeKeys:{mid}` を復号中に一時書き換えして
 * 回避していたが、それは同時復号で競合する。本テストはスタック側が storage を
 * 書き換えずに正しい鍵を選ぶことを固定する。
 *
 * GCM/CBC の実 ciphertext は mock せず、decryptE2EEMessageV2/V1 を trap して
 * 流入した privK / pubK を検証する (key_selection.test.ts と同じ手法)。
 */

const GROUP_MID = "c-group0000000000000000000000000000";

function makeE2EE(opts: {
  keysByKeyId: Record<string | number, { privKey: string; pubKey: string }>;
  latestKey: { privKey: string; pubKey: string; keyId?: number };
  groupPrivKeyB64: string;
  peerPubKey: Buffer;
}) {
  const lookups: (string | number)[] = [];
  const writes: string[] = [];
  const fakeBase = {
    profile: { mid: "u-self" },
    storage: {
      get(k: string) {
        const m = k.match(/^e2eeKeys:(.+)$/);
        if (!m) return Promise.resolve(null);
        const id = m[1];
        if (id === "u-self") {
          return Promise.resolve(JSON.stringify(opts.latestKey));
        }
        lookups.push(id);
        if (opts.keysByKeyId[id]) {
          return Promise.resolve(JSON.stringify(opts.keysByKeyId[id]));
        }
        return Promise.resolve(null);
      },
      set(k: string, _v: string) {
        writes.push(k);
        return Promise.resolve();
      },
      delete(k: string) {
        writes.push(`del:${k}`);
        return Promise.resolve();
      },
    },
    talk: {
      getE2EEPublicKeys() {
        return Promise.resolve([]);
      },
    },
    getToType() {
      return 2; // GROUP
    },
    log() {},
  };
  const e2ee = new E2EE(fakeBase as never);
  // getE2EELocalPublicKey を stub: グループ mid には GroupKey、user mid には peer pub を返す
  (e2ee as unknown as { getE2EELocalPublicKey: unknown }).getE2EELocalPublicKey = (
    mid: string,
    keyId?: string | number,
  ) => {
    if (typeof mid === "string" && (mid.startsWith("c") || mid.startsWith("r"))) {
      return Promise.resolve({ privKey: opts.groupPrivKeyB64, keyId: Number(keyId ?? 0) });
    }
    return Promise.resolve(opts.peerPubKey);
  };

  const seen: { privK: Buffer | null; pubK: Buffer | null } = { privK: null, pubK: null };
  (e2ee as unknown as { decryptE2EEMessageV2: unknown }).decryptE2EEMessageV2 = (
    _to: string,
    _from: string,
    _chunks: Buffer[],
    privK: Buffer,
    pubK: Buffer,
  ) => {
    seen.privK = privK;
    seen.pubK = pubK;
    return { text: "ok-stub", location: { title: "loc-stub" } };
  };
  (e2ee as unknown as { decryptE2EEMessageV1: unknown }).decryptE2EEMessageV1 = (
    _chunks: Buffer[],
    privK: Buffer,
    pubK: Buffer,
  ) => {
    seen.privK = privK;
    seen.pubK = pubK;
    return { text: "ok-stub-v1" };
  };

  return { e2ee, seen, lookups, writes };
}

function makeGroupMessage(opts: {
  senderKeyId: number;
  receiverKeyId: number;
  contentType: string;
  from: string;
  specVersion?: string;
}): never {
  function int4(v: number): Buffer {
    const b = Buffer.alloc(4);
    b.writeInt32BE(v, 0);
    return b;
  }
  return {
    from: opts.from,
    to: GROUP_MID,
    toType: "GROUP",
    contentType: opts.contentType,
    contentMetadata: { e2eeVersion: opts.specVersion ?? "2" },
    chunks: [
      Buffer.alloc(16), // salt
      Buffer.alloc(64), // message+tag
      Buffer.alloc(12), // sign/iv
      int4(opts.senderKeyId),
      int4(opts.receiverKeyId),
    ],
  } as never;
}

const OLD_KEY = { privKey: "AAAA", pubKey: "BBBB" };
const NEW_KEY = { privKey: "CCCC", pubKey: "DDDD" };

test("decryptE2EETextMessage — group self: pins self-key by envelope senderKeyId", async () => {
  const { e2ee, seen, lookups, writes } = makeE2EE({
    keysByKeyId: { "7": OLD_KEY, "11": NEW_KEY },
    latestKey: NEW_KEY,
    groupPrivKeyB64: "EEEE",
    peerPubKey: Buffer.alloc(32),
  });
  const msg = makeGroupMessage({
    senderKeyId: 7, // ローテ済みの旧鍵で送信された自分の履歴
    receiverKeyId: 55,
    contentType: "NONE",
    from: "u-self",
  });
  await e2ee.decryptE2EETextMessage(msg);
  assert(lookups.includes("7"), "expected by-keyId lookup for senderKeyId 7");
  assertEquals(
    seen.pubK!.toString("base64"),
    Buffer.from(OLD_KEY.pubKey, "base64").toString("base64"),
  );
  assertEquals(seen.privK!.toString("base64"), Buffer.from("EEEE", "base64").toString("base64"));
  // ストレージの mid 鍵を復号中に書き換えない (従来の swap 回避が不要なことの固定)
  assert(
    !writes.some((k) => k.includes("e2eeKeys:u-self")),
    `unexpected write to e2eeKeys:u-self: ${writes.join(",")}`,
  );
});

test("decryptE2EETextMessage — group self: falls back to latest mid key when by-id miss", async () => {
  const { e2ee, seen } = makeE2EE({
    keysByKeyId: {},
    latestKey: NEW_KEY,
    groupPrivKeyB64: "EEEE",
    peerPubKey: Buffer.alloc(32),
  });
  const msg = makeGroupMessage({
    senderKeyId: 7,
    receiverKeyId: 55,
    contentType: "NONE",
    from: "u-self",
  });
  await e2ee.decryptE2EETextMessage(msg);
  assertEquals(
    seen.pubK!.toString("base64"),
    Buffer.from(NEW_KEY.pubKey, "base64").toString("base64"),
  );
});

test("decryptE2EETextMessage — group non-self: peer key resolution unchanged", async () => {
  const peerPub = Buffer.alloc(32, 1);
  const { e2ee, seen } = makeE2EE({
    keysByKeyId: { "7": OLD_KEY },
    latestKey: NEW_KEY,
    groupPrivKeyB64: "EEEE",
    peerPubKey: peerPub,
  });
  const msg = makeGroupMessage({
    senderKeyId: 7,
    receiverKeyId: 55,
    contentType: "NONE",
    from: "u-them",
  });
  await e2ee.decryptE2EETextMessage(msg);
  assertEquals(seen.pubK!.toString("base64"), peerPub.toString("base64"));
});

test("decryptE2EEDataMessage — group self: pins self-key by envelope senderKeyId", async () => {
  const { e2ee, seen, lookups } = makeE2EE({
    keysByKeyId: { "7": OLD_KEY, "11": NEW_KEY },
    latestKey: NEW_KEY,
    groupPrivKeyB64: "EEEE",
    peerPubKey: Buffer.alloc(32),
  });
  const msg = makeGroupMessage({
    senderKeyId: 7,
    receiverKeyId: 55,
    contentType: "IMAGE",
    from: "u-self",
  });
  await e2ee.decryptE2EEDataMessage(msg);
  assert(lookups.includes("7"), "expected by-keyId lookup for senderKeyId 7");
  assertEquals(
    seen.pubK!.toString("base64"),
    Buffer.from(OLD_KEY.pubKey, "base64").toString("base64"),
  );
});

test("decryptE2EELocationMessage — group self: pins self-key by envelope senderKeyId", async () => {
  const { e2ee, seen, lookups } = makeE2EE({
    keysByKeyId: { "7": OLD_KEY, "11": NEW_KEY },
    latestKey: NEW_KEY,
    groupPrivKeyB64: "EEEE",
    peerPubKey: Buffer.alloc(32),
  });
  const msg = makeGroupMessage({
    senderKeyId: 7,
    receiverKeyId: 55,
    contentType: "LOCATION",
    from: "u-self",
  });
  await e2ee.decryptE2EELocationMessage(msg);
  assert(lookups.includes("7"), "expected by-keyId lookup for senderKeyId 7");
  assertEquals(
    seen.pubK!.toString("base64"),
    Buffer.from(OLD_KEY.pubKey, "base64").toString("base64"),
  );
});

test("decryptE2EETextMessage — group self specVersion 1 (CBC): pins self-key by senderKeyId", async () => {
  const { e2ee, seen, lookups } = makeE2EE({
    keysByKeyId: { "7": OLD_KEY, "11": NEW_KEY },
    latestKey: NEW_KEY,
    groupPrivKeyB64: "EEEE",
    peerPubKey: Buffer.alloc(32),
  });
  const msg = makeGroupMessage({
    senderKeyId: 7,
    receiverKeyId: 55,
    contentType: "NONE",
    from: "u-self",
    specVersion: "1",
  });
  await e2ee.decryptE2EETextMessage(msg);
  assert(lookups.includes("7"), "expected by-keyId lookup for senderKeyId 7");
  assertEquals(
    seen.pubK!.toString("base64"),
    Buffer.from(OLD_KEY.pubKey, "base64").toString("base64"),
  );
});
