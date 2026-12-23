import { describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import crypto from "node:crypto";
import { ensureGroupKeyById } from "./groupE2EE.js";
import { generateSharedSecret, getSHA256Sum, xorHalves } from "../e2ee/primitives.js";
import { x25519PublicKey } from "../../stack/base/e2ee/x25519.js";

/**
 * M5 緩和策: グループ鍵ラップ（認証なし AES-CBC）の unwrap 検証。
 * 正しい 32B スカラーだけを採用し、長さ違い・全ゼロ・改変された暗号文は拒否する。
 */

const MY_MID = "u-self00000000000000000000000000000";
const CHAT_MID = "c-group0000000000000000000000000000";

function makePair(keyId: number) {
  const privBuf = Buffer.from(new Uint8Array(32).map((_, i) => (keyId + i * 13 + 1) % 256));
  const pubBuf = x25519PublicKey(privBuf);
  return {
    keyId,
    privBuf,
    pubBuf,
    privKey: privBuf.toString("base64"),
    pubKey: pubBuf.toString("base64"),
  };
}

function wrapGroupKey(selfPriv: Buffer, creatorPub: Buffer, plaintext: Buffer): Buffer {
  const shared = generateSharedSecret(selfPriv, creatorPub);
  const aesKey = getSHA256Sum(Buffer.from(shared), "Key");
  const aesIv = xorHalves(getSHA256Sum(Buffer.from(shared), "IV"));
  const cipher = crypto.createCipheriv("aes-256-cbc", aesKey, aesIv);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

function makeClient(shared: {
  groupKeyId: number;
  receiverKeyId: number;
  creatorKeyId: number;
  creator: string;
  encryptedSharedKey: Buffer;
}) {
  const self = makePair(7);
  const store = new Map<string, string>();
  store.set("e2eeKeys:7", JSON.stringify({ keyId: 7, privKey: self.privKey, pubKey: self.pubKey }));
  const client = {
    profile: { mid: MY_MID },
    storage: {
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string) => {
        store.set(k, v);
      },
      delete: async (k: string) => {
        store.delete(k);
      },
    },
    talk: {
      getE2EEPublicKeys: async () => [{ keyId: 7, keyData: self.pubBuf }],
      getE2EEGroupSharedKey: async () => shared,
      getLastE2EEGroupSharedKey: async () => shared,
    },
    log: () => {},
  };
  return { client: client as never, self, store };
}

describe("ensureGroupKeyById — group key unwrap validation (M5)", () => {
  test("正しい 32B グループ鍵は unwrap できる", async () => {
    const self = makePair(7);
    const { client } = makeClient({
      groupKeyId: 55,
      receiverKeyId: 7,
      creatorKeyId: 7,
      creator: MY_MID,
      encryptedSharedKey: wrapGroupKey(self.privBuf, self.pubBuf, crypto.randomBytes(32)),
    });
    const got = await ensureGroupKeyById(client, CHAT_MID, 55);
    expect(got.keyId).toBe(55);
    expect(Buffer.from(got.privKey, "base64").length).toBe(32);
  });

  test("改変された暗号文は unwrap できない", async () => {
    const self = makePair(7);
    // 最後のブロックを改変する（パディング破壊が大半だが、たまたま通っても
    // 32B 検証が不正な鍵の採用を防ぐ）
    const encryptedSharedKey = wrapGroupKey(self.privBuf, self.pubBuf, crypto.randomBytes(32));
    const lastByte = encryptedSharedKey.at(-1) ?? 0;
    encryptedSharedKey[encryptedSharedKey.length - 1] = lastByte ^ 0xff;
    const { client } = makeClient({
      groupKeyId: 55,
      receiverKeyId: 7,
      creatorKeyId: 7,
      creator: MY_MID,
      encryptedSharedKey,
    });
    await expect(ensureGroupKeyById(client, CHAT_MID, 55)).rejects.toThrow();
  });

  test("48B に復号されるラップは拒否される", async () => {
    const self = makePair(7);
    const { client } = makeClient({
      groupKeyId: 55,
      receiverKeyId: 7,
      creatorKeyId: 7,
      creator: MY_MID,
      encryptedSharedKey: wrapGroupKey(self.privBuf, self.pubBuf, crypto.randomBytes(48)),
    });
    await expect(ensureGroupKeyById(client, CHAT_MID, 55)).rejects.toThrow(
      "missing self privKey for group unwrap",
    );
  });

  test("全ゼロのスカラーは拒否される", async () => {
    const self = makePair(7);
    const { client } = makeClient({
      groupKeyId: 55,
      receiverKeyId: 7,
      creatorKeyId: 7,
      creator: MY_MID,
      encryptedSharedKey: wrapGroupKey(self.privBuf, self.pubBuf, Buffer.alloc(32)),
    });
    await expect(ensureGroupKeyById(client, CHAT_MID, 55)).rejects.toThrow(
      "missing self privKey for group unwrap",
    );
  });

  test("不正な公開鍵のメンバーが作ったグループ鍵は、平文にも落とさないエラーにする", async () => {
    const { client } = makeClient({
      groupKeyId: 55,
      receiverKeyId: 7,
      creatorKeyId: 9,
      creator: "u-creator",
      encryptedSharedKey: Buffer.alloc(48),
    });
    for (const [key, error] of [
      [Buffer.alloc(32), { code: "E2EE_PEER_KEY_INVALID" }],
      [Buffer.alloc(31, 9), { code: "E2EE_PEER_KEY_INVALID" }],
      [Buffer.alloc(0), { message: expect.stringContaining("missing self privKey") }],
      [makePair(9).pubBuf, { message: expect.stringContaining("missing self privKey") }],
    ] as const) {
      Object.assign(client, { e2ee: { getE2EELocalPublicKey: async () => key } });
      await expect(ensureGroupKeyById(client, CHAT_MID, 55)).rejects.toMatchObject(error);
    }
  });
});
