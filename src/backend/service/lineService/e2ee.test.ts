/**
 * lineService/e2ee.test.ts — decryptE2EEMessageSafe の回帰テスト。
 *
 * 自分が送ったグループ履歴の復号で、共有ストレージの `e2eeKeys:<mid>` を
 * 復号中に一時書き換えないことを固定する。従来の swap は同時復号で競合し、
 * restore が他方の中間値を上書きする問題があった。プロトコルスタックが
 * envelope の senderKeyId で自己鍵をピン留めするようになったため不要。
 *
 * 実際の Curve25519 鍵・AES-256-GCM で encrypt → decrypt の往復を検証する
 * (ネットワークは使わず、talk/storage はスタブ)。
 */

import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  letterSealingAAD,
  letterSealingSharedSecret,
  getPeerKeyChange,
  getPeerKeyPin,
} from "@vyline-dev/protocol";
import { decryptE2EEMessageSafe } from "./e2ee.js";

const MY_MID = "u-self00000000000000000000000000000";
const PEER_MID = "u-peer00000000000000000000000000001";

// テスト用に生成した Curve25519 鍵ペア (テストベクタ。秘密情報ではない)
const KEY7 = {
  keyId: 7,
  privKey: "35RFIMrxl4hABha0D+invyX2OYhy231w50nuPe9zLZI=",
  pubKey: "k68xwWimMqMvClOAkk6nbxISWtojGIpzyT71BLZvmzE=",
};
const KEY8 = {
  keyId: 8,
  privKey: "u35CKg5N/46aojCd3scfwwJs6Xcte79YzIqrEwnF9CM=",
  pubKey: "bfSDhyWzaq+AvkCpySj23FCbLKl/4CljdJr4BB68K3E=",
};
const KEY11 = {
  keyId: 11,
  privKey: "HlJm1Q+trl6HEx7RY82jofDeHxftEZN+mscuS/hkF5Y=",
  pubKey: "ZnyCsxqMxoqgCcADRo40EKERq8rSvM6c2rPez+y4amg=",
};
const GROUP_PRIV_55 = "JdnznOIgN6tTLayw4h3kwIaMyhMEGCb+r+qTq9wyL3I=";
const GROUP_KEY_ID = 55;

type SelfKey = typeof KEY7;

function sha256Concat(...parts: (string | Buffer)[]): Buffer {
  const hash = createHash("sha256");
  for (const p of parts) hash.update(typeof p === "string" ? Buffer.from(p) : p);
  return hash.digest();
}

function int4(v: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(v, 0);
  return b;
}

/** letterSealing.ts と同じ手順でグループ向け chunks を組み立てる (specVersion=2, text) */
function encryptGroupText(
  chatMid: string,
  senderKey: SelfKey,
  text: string,
  from = MY_MID,
): Buffer[] {
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const shared = letterSealingSharedSecret(
    Buffer.from(GROUP_PRIV_55, "base64"),
    Buffer.from(senderKey.pubKey, "base64"),
  );
  const gcmKey = sha256Concat(Buffer.from(shared), salt, "Key");
  const aad = letterSealingAAD(chatMid, from, senderKey.keyId, GROUP_KEY_ID, 2, 0);
  const cipher = createCipheriv("aes-256-gcm", gcmKey, nonce);
  cipher.setAAD(aad);
  const enc = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify({ text }))),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return [salt, enc, nonce, int4(senderKey.keyId), int4(GROUP_KEY_ID)];
}

function makeClient(opts?: { peerKeys?: Map<number, string> }) {
  const store = new Map<string, string>();
  const writes: string[] = [];
  const peerKeys = opts?.peerKeys ?? new Map<number, string>();
  const client = {
    base: {
      profile: { mid: MY_MID },
      storage: {
        get: (k: string) => Promise.resolve(store.get(k) ?? null),
        set: (k: string, v: string) => {
          writes.push(k);
          store.set(k, v);
          return Promise.resolve();
        },
        delete: (k: string) => {
          writes.push(`del:${k}`);
          store.delete(k);
          return Promise.resolve();
        },
      },
      talk: {
        getLastE2EEGroupSharedKey: () => Promise.resolve({ groupKeyId: GROUP_KEY_ID }),
        getE2EEPublicKeys: () => Promise.resolve([]),
        getE2EEPublicKey: (p: { mid: string; keyId: number }) => {
          const pub = peerKeys.get(p.keyId);
          if (!pub) return Promise.reject(new Error(`no key ${p.mid}:${p.keyId}`));
          return Promise.resolve({ keyId: p.keyId, keyData: Buffer.from(pub, "base64") });
        },
        negotiateE2EEPublicKey: () => {
          const entries = [...peerKeys.entries()];
          const latest = entries[entries.length - 1];
          if (!latest) return Promise.resolve({ specVersion: -1, publicKey: null });
          return Promise.resolve({
            specVersion: 2,
            publicKey: { keyId: latest[0], keyData: Buffer.from(latest[1], "base64") },
          });
        },
      },
      e2ee: {
        decryptE2EEMessage: () =>
          Promise.reject(new Error("protocol fallback must not run in this test")),
      },
      log: () => {},
    },
  };
  return { client: client as never, store, writes };
}

function seedGroupSelfKeys(store: Map<string, string>, chatMid: string, keys: SelfKey[]): void {
  // e2eeKeys:<mid> にはローテ後の最新鍵が載っている状態
  store.set(`e2eeKeys:${MY_MID}`, JSON.stringify(KEY11));
  for (const k of [...keys, KEY11]) {
    store.set(`e2eeKeys:${k.keyId}`, JSON.stringify(k));
  }
  store.set(
    `e2eeGroupKeys:${chatMid}:${GROUP_KEY_ID}`,
    JSON.stringify({ privKey: GROUP_PRIV_55, keyId: GROUP_KEY_ID }),
  );
}

describe("decryptE2EEMessageSafe — group self history", () => {
  test("rotated-key message decrypts without rewriting e2eeKeys:<mid>", async () => {
    const { client, store, writes } = makeClient();
    const chatMid = "ce2eetestselfhistory0000000000001";
    seedGroupSelfKeys(store, chatMid, [KEY7]);
    const msg = {
      id: "m1",
      from: MY_MID,
      to: chatMid,
      contentType: "NONE",
      contentMetadata: {},
      chunks: encryptGroupText(chatMid, KEY7, "rotated hello"),
    };
    const out = await decryptE2EEMessageSafe(client, "acct1", chatMid, msg);
    expect(out.text).toBe("rotated hello");
    // 復号中に mid 鍵を書き換えない (swap 廃止の回帰ピン)
    expect(writes.filter((k) => k.includes(`e2eeKeys:${MY_MID}`))).toEqual([]);
    expect(store.get(`e2eeKeys:${MY_MID}`)).toBe(JSON.stringify(KEY11));
  });

  test("concurrent decrypts of messages under different rotated keyIds both succeed", async () => {
    const { client, store, writes } = makeClient();
    const chatMid = "ce2eetestselfhistory0000000000002";
    seedGroupSelfKeys(store, chatMid, [KEY7, KEY8]);
    const msgA = {
      id: "mA",
      from: MY_MID,
      to: chatMid,
      contentType: "NONE",
      contentMetadata: {},
      chunks: encryptGroupText(chatMid, KEY7, "first"),
    };
    const msgB = {
      id: "mB",
      from: MY_MID,
      to: chatMid,
      contentType: "NONE",
      contentMetadata: {},
      chunks: encryptGroupText(chatMid, KEY8, "second"),
    };
    const [a, b] = await Promise.all([
      decryptE2EEMessageSafe(client, "acct1", chatMid, msgA),
      decryptE2EEMessageSafe(client, "acct1", chatMid, msgB),
    ]);
    expect(a.text).toBe("first");
    expect(b.text).toBe("second");
    expect(writes.filter((k) => k.includes(`e2eeKeys:${MY_MID}`))).toEqual([]);
    expect(store.get(`e2eeKeys:${MY_MID}`)).toBe(JSON.stringify(KEY11));
  });

  test.each([
    ["self key", MY_MID, `e2eeKeys:${KEY7.keyId}`],
    ["peer pin", PEER_MID, `e2eePeerPins:${PEER_MID}`],
  ])("an unreadable %s does not discard readable group keys", async (name, from, unreadable) => {
    const { client, store } = makeClient({ peerKeys: new Map([[KEY7.keyId, KEY7.pubKey]]) });
    const chatMid = `ce2eetest-${name}`;
    seedGroupSelfKeys(store, chatMid, [KEY7]);
    const groupKeyRow = `e2eeGroupKeys:${chatMid}:${GROUP_KEY_ID}`;
    const { storage } = (client as { base: { storage: { get(k: string): Promise<unknown> } } })
      .base;
    const get = storage.get;
    storage.get = (k) =>
      k === unreadable
        ? Promise.reject(new Error("stored protocol value could not be decrypted"))
        : get(k);
    const msg = {
      id: "m-unreadable",
      from,
      to: chatMid,
      contentType: "NONE",
      contentMetadata: {},
      chunks: encryptGroupText(chatMid, KEY7, "secret", from),
    };
    expect(await decryptE2EEMessageSafe(client, "acct1", chatMid, msg)).toBe(msg);
    expect(store.has(groupKeyRow)).toBe(true);
  });

  test("message without chunks passes through untouched", async () => {
    const { client } = makeClient();
    const msg = {
      id: "m0",
      from: "u-other",
      to: "ce2eetest000000000000000000000003",
      text: "plain",
    };
    const out = await decryptE2EEMessageSafe(
      client,
      "acct1",
      "ce2eetest000000000000000000000003",
      msg,
    );
    expect(out).toBe(msg);
  });
});

/** letterSealing.ts と同じ手順で DM 向け chunks を組み立てる (specVersion=2, text) */
function encryptDmText(
  to: string,
  from: string,
  senderKey: SelfKey,
  receiverPubKeyB64: string,
  receiverKeyId: number,
  text: string,
): Buffer[] {
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const shared = letterSealingSharedSecret(
    Buffer.from(senderKey.privKey, "base64"),
    Buffer.from(receiverPubKeyB64, "base64"),
  );
  const gcmKey = sha256Concat(Buffer.from(shared), salt, "Key");
  const aad = letterSealingAAD(to, from, senderKey.keyId, receiverKeyId, 2, 0);
  const cipher = createCipheriv("aes-256-gcm", gcmKey, nonce);
  cipher.setAAD(aad);
  const enc = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify({ text }))),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return [salt, enc, nonce, int4(senderKey.keyId), int4(receiverKeyId)];
}

describe("decryptE2EEMessageSafe — DM peer key TOFU pinning (H2)", () => {
  test("正当にローテーションした相手鍵での復号成功でピンが更新され、変更が記録される", async () => {
    const peerKeys = new Map<number, string>([[KEY7.keyId, KEY7.pubKey]]);
    const { client, store } = makeClient({ peerKeys });
    // 自分の鍵 (受信側): KEY11 が最新
    store.set(`e2eeKeys:${MY_MID}`, JSON.stringify(KEY11));
    store.set(`e2eeKeys:${KEY11.keyId}`, JSON.stringify(KEY11));

    const dm = (id: string, chunks: Buffer[]) => ({
      id,
      from: PEER_MID,
      to: MY_MID,
      contentType: "NONE",
      contentMetadata: {},
      chunks,
    });

    // 旧鍵 (KEY7) のメッセージで復号 → ピン留め
    const out1 = await decryptE2EEMessageSafe(
      client,
      "acct1",
      PEER_MID,
      dm("d1", encryptDmText(MY_MID, PEER_MID, KEY7, KEY11.pubKey, KEY11.keyId, "old")),
    );
    expect(out1.text).toBe("old");
    expect((await getPeerKeyPin(client, PEER_MID))?.keyId).toBe(KEY7.keyId);

    // 相手が KEY8 へローテーションし、新鍵で暗号化したメッセージを受信
    peerKeys.set(KEY8.keyId, KEY8.pubKey);
    const out2 = await decryptE2EEMessageSafe(
      client,
      "acct1",
      PEER_MID,
      dm("d2", encryptDmText(MY_MID, PEER_MID, KEY8, KEY11.pubKey, KEY11.keyId, "new")),
    );
    expect(out2.text).toBe("new");
    const pin = await getPeerKeyPin(client, PEER_MID);
    expect(pin?.keyId).toBe(KEY8.keyId);
    const change = await getPeerKeyChange(client, PEER_MID);
    expect(change?.oldKeyId).toBe(KEY7.keyId);
    expect(change?.newKeyId).toBe(KEY8.keyId);
    expect(change?.acknowledged).toBe(false);
  });
});
