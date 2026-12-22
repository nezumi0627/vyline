import { describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import crypto from "node:crypto";
import { x25519 } from "@noble/curves/ed25519.js";
import { E2EE } from "./mod.ts";

/**
 * プロトコル層 E2EE ハードニング（M4 / M5 / M6 / L1 / L3）のテスト。
 *
 * - M4: サーバ鍵照合は fail-closed。不一致・未登録は false、RPC 失敗は例外を伝播。
 *   decodeE2EEKeyV1 は不一致の鍵を保存せず、不明時は未検証イベントを出して保存する
 *   （ログイン時 auth 前は照合不能のため、事後検証に委譲）。
 * - M6: V1（AES-256-CBC、認証なし）復号は既定で拒否。VYLINE_E2EE_ALLOW_V1=1
 *   でのみ許可し、パディングエラー時の autoPadding フォールバックは無い。
 * - L1: e2eeLog は鍵素材・平文を出さない（長さ・ハッシュ・keyId のみ）。
 * - L3: レガシー非スコープ公開鍵キャッシュ e2eePublicKeys:{keyId} は読まない。
 * - M5: グループ鍵 unwrap は 32B・非ゼロを厳密に検査する。
 */

const MY_MID = "u-self00000000000000000000000000000";
const PEER_MID = "u-peer00000000000000000000000000000";
const GROUP_MID = "c-group0000000000000000000000000000";

function makePair(keyId: number) {
  const seed = new Uint8Array(32).map((_, i) => (keyId + i * 13 + 1) % 256);
  const pair = x25519.keygen(seed);
  return {
    keyId,
    privBuf: Buffer.from(pair.secretKey),
    pubBuf: Buffer.from(pair.publicKey),
    privKey: Buffer.from(pair.secretKey).toString("base64"),
    pubKey: Buffer.from(pair.publicKey).toString("base64"),
  };
}

function int4(v: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(v, 0);
  return b;
}

type TalkOverrides = {
  getE2EEPublicKeys?: () => Promise<unknown[]>;
  getE2EEPublicKey?: (p: { mid: string; keyId: number }) => Promise<unknown>;
  getLastE2EEGroupSharedKey?: (p: { keyVersion: number; chatMid: string }) => Promise<unknown>;
  negotiateE2EEPublicKey?: (p: { mid: string }) => Promise<unknown>;
  getLastE2EEPublicKeys?: (p: { chatMid: string }) => Promise<unknown>;
  registerE2EEGroupKey?: (p: unknown) => Promise<unknown>;
};

function makeE2EE(talkOverrides: TalkOverrides = {}) {
  const store = new Map<string, string>();
  const logs: Array<{ type: string; data: unknown }> = [];
  const emitted: Array<{ event: string; payload: unknown }> = [];
  const base = {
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
      getE2EEPublicKeys: async () => [],
      getE2EEPublicKey: async () => {
        throw new Error("no key");
      },
      getLastE2EEGroupSharedKey: async () => {
        throw new Error("no group key");
      },
      negotiateE2EEPublicKey: async () => {
        throw new Error("no negotiate");
      },
      ...talkOverrides,
    },
    getToType: (mid: string) => {
      if (mid.startsWith("u")) return 0;
      if (mid.startsWith("c") || mid.startsWith("r")) return 2;
      return null;
    },
    log: (type: string, data: unknown) => {
      logs.push({ type, data });
    },
    emit: (event: string, payload: unknown) => {
      emitted.push({ event, payload });
    },
    thrift: {
      readThriftStruct: () => {
        throw new Error("thrift unused in this test");
      },
    },
  };
  const e2ee = new E2EE(base as never);
  return { e2ee, base, store, logs, emitted };
}

async function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => Promise<void> | void,
): Promise<void> {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** V1（AES-256-CBC）暗号文を chunks 形式で作る。pad=false はパディング無し 32B 平文。 */
function makeV1Chunks(
  e2ee: E2EE,
  privK: Buffer,
  pubK: Buffer,
  plaintext: Buffer,
  pad = true,
): Buffer[] {
  const salt = crypto.randomBytes(16);
  const shared = e2ee.generateSharedSecret(privK, pubK);
  const aesKey = e2ee.getSHA256Sum(Buffer.from(shared), salt, "Key");
  const aesIv = e2ee.xor(e2ee.getSHA256Sum(Buffer.from(shared), salt, "IV"));
  const cipher = crypto.createCipheriv("aes-256-cbc", aesKey, aesIv);
  if (!pad) cipher.setAutoPadding(false);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return [salt, ciphertext, crypto.randomBytes(12), int4(7), int4(11)];
}

/** グループ共有鍵ラップ（tryRegisterE2EEGroupKey と同じ AES-256-CBC 構成） */
function wrapGroupKey(e2ee: E2EE, selfPriv: Buffer, creatorPub: Buffer, plaintext: Buffer) {
  const shared = e2ee.generateSharedSecret(selfPriv, creatorPub);
  const aesKey = e2ee.getSHA256Sum(Buffer.from(shared), "Key");
  const aesIv = e2ee.xor(e2ee.getSHA256Sum(Buffer.from(shared), "IV"));
  const cipher = crypto.createCipheriv("aes-256-cbc", aesKey, aesIv);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

describe("M4 verifyStoredKeyAgainstServer", () => {
  test("サーバ登録と一致すれば true", async () => {
    const self = makePair(7);
    const { e2ee } = makeE2EE({
      getE2EEPublicKeys: async () => [{ keyId: 7, keyData: self.pubBuf }],
    });
    expect(await e2ee.verifyStoredKeyAgainstServer(7, self.privBuf)).toBe(true);
  });

  test('数値 field（"2"/"4"）のサーバ応答でも照合できる', async () => {
    const self = makePair(7);
    const { e2ee } = makeE2EE({
      getE2EEPublicKeys: async () => [{ "2": 7, "4": self.pubBuf }],
    });
    expect(await e2ee.verifyStoredKeyAgainstServer(7, self.privBuf)).toBe(true);
  });

  test("公開鍵が違えば false（保存しない側の判定）", async () => {
    const self = makePair(7);
    const other = makePair(99);
    const { e2ee } = makeE2EE({
      getE2EEPublicKeys: async () => [{ keyId: 7, keyData: other.pubBuf }],
    });
    expect(await e2ee.verifyStoredKeyAgainstServer(7, self.privBuf)).toBe(false);
  });

  test("keyId がサーバに無ければ false（旧コードは true を返していた）", async () => {
    const self = makePair(7);
    const { e2ee } = makeE2EE({
      getE2EEPublicKeys: async () => [{ keyId: 8, keyData: self.pubBuf }],
    });
    expect(await e2ee.verifyStoredKeyAgainstServer(7, self.privBuf)).toBe(false);
  });

  test("RPC 失敗は例外を伝播させる（不明を true とみなさない）", async () => {
    const self = makePair(7);
    const { e2ee } = makeE2EE({
      getE2EEPublicKeys: async () => {
        throw new Error("network down");
      },
    });
    await expect(e2ee.verifyStoredKeyAgainstServer(7, self.privBuf)).rejects.toThrow(
      "network down",
    );
  });
});

describe("M4 decodeE2EEKeyV1", () => {
  function stubKeychain(e2ee: E2EE, pair: ReturnType<typeof makePair>) {
    (e2ee as unknown as { decryptKeyChain: unknown }).decryptKeyChain = () => [
      pair.privBuf,
      pair.pubBuf,
    ];
  }

  test("不一致の鍵は保存せず undefined を返し keyMismatch を emit する", async () => {
    const self = makePair(7);
    const other = makePair(99);
    const { e2ee, store, emitted } = makeE2EE({
      getE2EEPublicKeys: async () => [{ keyId: 7, keyData: other.pubBuf }],
    });
    stubKeychain(e2ee, self);
    const res = await e2ee.decodeE2EEKeyV1(
      {
        encryptedKeyChain: "AAAA",
        keyId: 7,
        publicKey: self.pubKey,
        e2eeVersion: 1,
      },
      Buffer.alloc(32),
    );
    expect(res).toBeUndefined();
    expect(store.get("e2eeKeys:7")).toBeUndefined();
    expect(emitted.some((e) => e.event === "e2ee:keyMismatch")).toBe(true);
  });

  test("一致すれば保存して鍵を返す", async () => {
    const self = makePair(7);
    const { e2ee, store, emitted } = makeE2EE({
      getE2EEPublicKeys: async () => [{ keyId: 7, keyData: self.pubBuf }],
    });
    stubKeychain(e2ee, self);
    const res = await e2ee.decodeE2EEKeyV1(
      {
        encryptedKeyChain: "AAAA",
        keyId: 7,
        publicKey: self.pubKey,
        e2eeVersion: 1,
      },
      Buffer.alloc(32),
    );
    expect(res?.keyId).toBe(7);
    expect(store.get("e2eeKeys:7")).toContain(self.privKey);
    expect(emitted.some((e) => e.event === "e2ee:keyMismatch")).toBe(false);
  });

  test("照合不能時は保存して keyUnverified を emit する（事後検証に委譲）", async () => {
    const self = makePair(7);
    const { e2ee, store, emitted } = makeE2EE({
      getE2EEPublicKeys: async () => {
        throw new Error("no auth yet");
      },
    });
    stubKeychain(e2ee, self);
    const res = await e2ee.decodeE2EEKeyV1(
      {
        encryptedKeyChain: "AAAA",
        keyId: 7,
        publicKey: self.pubKey,
        e2eeVersion: 1,
      },
      Buffer.alloc(32),
    );
    expect(res?.keyId).toBe(7);
    expect(store.get("e2eeKeys:7")).toContain(self.privKey);
    expect(emitted.some((e) => e.event === "e2ee:keyUnverified")).toBe(true);
  });
});

describe("M6 decryptE2EEMessageV1", () => {
  test("既定では拒否する（E2EE_V1_UNSUPPORTED）", async () => {
    const self = makePair(7);
    const peer = makePair(11);
    const { e2ee } = makeE2EE();
    const chunks = makeV1Chunks(
      e2ee,
      self.privBuf,
      peer.pubBuf,
      Buffer.from(JSON.stringify({ text: "hello-v1" })),
    );
    await withEnv({ VYLINE_E2EE_ALLOW_V1: undefined }, () => {
      expect(() => e2ee.decryptE2EEMessageV1(chunks, self.privBuf, peer.pubBuf)).toThrow(
        "rejected by default",
      );
    });
  });

  test("VYLINE_E2EE_ALLOW_V1=1 のときだけ復号できる", async () => {
    const self = makePair(7);
    const peer = makePair(11);
    const { e2ee } = makeE2EE();
    const chunks = makeV1Chunks(
      e2ee,
      self.privBuf,
      peer.pubBuf,
      Buffer.from(JSON.stringify({ text: "hello-v1" })),
    );
    await withEnv({ VYLINE_E2EE_ALLOW_V1: "1" }, () => {
      expect(e2ee.decryptE2EEMessageV1(chunks, self.privBuf, peer.pubBuf)).toEqual({
        text: "hello-v1",
      });
    });
  });

  test("許可時でもパディング無しの暗号文は失敗する（autoPadding フォールバック無し）", async () => {
    const self = makePair(7);
    const peer = makePair(11);
    const { e2ee } = makeE2EE();
    // ちょうど 32B の JSON 平文をパディング無しで暗号化。旧コードは
    // setAutoPadding(false) の再試行でこれを復号してしまっていた。
    let plain = `{"text":"hi"}`;
    while (Buffer.byteLength(plain) < 32) plain = plain.replace("}", " }");
    expect(Buffer.byteLength(plain)).toBe(32);
    const chunks = makeV1Chunks(e2ee, self.privBuf, peer.pubBuf, Buffer.from(plain), false);
    await withEnv({ VYLINE_E2EE_ALLOW_V1: "1" }, () => {
      expect(() => e2ee.decryptE2EEMessageV1(chunks, self.privBuf, peer.pubBuf)).toThrow();
    });
  });
});

describe("L1 e2eeLog", () => {
  const e2eeLog = (e2ee: E2EE, type: string, message: unknown) =>
    (e2ee as unknown as { e2eeLog: (t: string, m: unknown) => void }).e2eeLog(type, message);

  test("デバッグ無効時はログを出さない", async () => {
    const { e2ee, logs } = makeE2EE();
    await withEnv({ VYLINE_E2EE_DEBUG: undefined }, () => {
      e2eeLog(e2ee, "t", { keyId: 7 });
    });
    expect(logs.length).toBe(0);
  });

  test("Buffer・base64 文字列は長さ＋ハッシュのみになり、keyId は残る", async () => {
    const self = makePair(7);
    const { e2ee, logs } = makeE2EE();
    await withEnv({ VYLINE_E2EE_DEBUG: "1" }, () => {
      e2eeLog(e2ee, "t", {
        privKey: self.privBuf,
        pubKey: self.pubKey,
        keyId: 7,
        count: 3,
      });
    });
    expect(logs.length).toBe(1);
    const msg = logs[0]?.data as { message: Record<string, unknown> };
    expect(msg.message.privKey).toEqual({ bytes: 32, sha256: expect.any(String) });
    expect(msg.message.pubKey).toEqual({
      redacted: true,
      length: 44,
      sha256: expect.any(String),
    });
    expect(msg.message.keyId).toBe(7);
    expect(msg.message.count).toBe(3);
    const dumped = JSON.stringify(logs);
    expect(dumped).not.toContain(self.privKey);
    expect(dumped).not.toContain(self.pubKey);
  });

  test("V1 復号の平文ログは長さ＋ハッシュのみ", async () => {
    const self = makePair(7);
    const peer = makePair(11);
    const { e2ee, logs } = makeE2EE();
    const chunks = makeV1Chunks(
      e2ee,
      self.privBuf,
      peer.pubBuf,
      Buffer.from(JSON.stringify({ text: "hello-v1-secret" })),
    );
    await withEnv({ VYLINE_E2EE_DEBUG: "1", VYLINE_E2EE_ALLOW_V1: "1" }, () => {
      e2ee.decryptE2EEMessageV1(chunks, self.privBuf, peer.pubBuf);
    });
    expect(JSON.stringify(logs)).not.toContain("hello-v1-secret");
    const entry = logs.find(
      (l) => (l.data as { type?: string }).type === "decryptE2EEMessageV1DecryptedMessage",
    );
    expect(entry).toBeDefined();
    expect((entry?.data as { message: unknown }).message).toEqual({
      length: expect.any(Number),
      sha256: expect.any(String),
    });
  });
});

describe("L3 getE2EELocalPublicKey", () => {
  test("レガシー e2eePublicKeys:{keyId} は読まず、by-id RPC の鍵を使う", async () => {
    const peer = makePair(20);
    const wrong = makePair(99);
    const { e2ee, store } = makeE2EE({
      getE2EEPublicKey: async () => ({ keyData: peer.pubBuf }),
    });
    // 旧キャッシュに別鍵を仕込む（旧コードはこれを使っていた）
    store.set("e2eePublicKeys:20", wrong.pubKey);
    const got = await e2ee.getE2EELocalPublicKey(PEER_MID, 20);
    expect(Buffer.from(got as Buffer).toString("base64")).toBe(peer.pubKey);
    // スコープ付きキャッシュに正しい鍵が保存される
    expect(store.get(`e2eePublicKeys:peer:${PEER_MID}:20`)).toBe(peer.pubKey);
  });
});

describe("M5 getE2EELocalPublicKey group unwrap", () => {
  function makeGroupBase(encryptedSharedKey: Buffer) {
    const self = makePair(7);
    const { e2ee, store, emitted } = makeE2EE({
      getE2EEPublicKey: async () => ({ keyData: self.pubBuf }),
      getLastE2EEGroupSharedKey: async () => ({
        groupKeyId: 55,
        creator: MY_MID,
        creatorKeyId: 7,
        receiverKeyId: 7,
        encryptedSharedKey,
      }),
    });
    store.set(
      "e2eeKeys:7",
      JSON.stringify({ keyId: 7, privKey: self.privKey, pubKey: self.pubKey }),
    );
    return { e2ee, store, emitted, self };
  }

  test("正しい 32B グループ鍵は採用される", async () => {
    const scalar = crypto.randomBytes(32);
    const probe = makeE2EE();
    const wrapped = wrapGroupKey(probe.e2ee, makePair(7).privBuf, makePair(7).pubBuf, scalar);
    const { e2ee } = makeGroupBase(wrapped);
    const got = (await e2ee.getE2EELocalPublicKey(GROUP_MID)) as {
      privKey: string;
      keyId: number;
    };
    expect(got.keyId).toBe(55);
    expect(got.privKey).toBe(scalar.toString("base64"));
  });

  test("48B に復号される改変ラップは拒否される", async () => {
    const probe = makeE2EE();
    const wrapped = wrapGroupKey(
      probe.e2ee,
      makePair(7).privBuf,
      makePair(7).pubBuf,
      crypto.randomBytes(48),
    );
    const { e2ee, emitted } = makeGroupBase(wrapped);
    let caught: unknown;
    try {
      await e2ee.getE2EELocalPublicKey(GROUP_MID);
    } catch (err) {
      caught = err;
    }
    expect((caught as Error)?.name).toBe("E2EE_GROUP_KEY_INVALID");
    expect(emitted.some((e) => e.event === "e2ee:groupKeyInvalid")).toBe(true);
  });

  test("全ゼロのスカラーは拒否される", async () => {
    const probe = makeE2EE();
    const wrapped = wrapGroupKey(
      probe.e2ee,
      makePair(7).privBuf,
      makePair(7).pubBuf,
      Buffer.alloc(32),
    );
    const { e2ee } = makeGroupBase(wrapped);
    let caught: unknown;
    try {
      await e2ee.getE2EELocalPublicKey(GROUP_MID);
    } catch (err) {
      caught = err;
    }
    expect((caught as Error)?.name).toBe("E2EE_GROUP_KEY_INVALID");
  });
});

describe("不正な公開鍵 (共有鍵が全ゼロになる)", () => {
  test("メンバーの鍵が不正なら、グループ鍵を登録しない", async () => {
    const self = makePair(7);
    let registered = false;
    const { e2ee, store } = makeE2EE({
      getLastE2EEPublicKeys: async () => ({
        [MY_MID]: { keyId: 7, keyData: self.pubBuf },
        [PEER_MID]: { keyId: 20, keyData: Buffer.alloc(32) },
      }),
      registerE2EEGroupKey: async () => {
        registered = true;
      },
    });
    store.set(
      "e2eeKeys:7",
      JSON.stringify({ keyId: 7, privKey: self.privKey, pubKey: self.pubKey }),
    );
    await expect(e2ee.tryRegisterE2EEGroupKey(GROUP_MID)).rejects.toThrow(
      "invalid private or public key",
    );
    expect(registered).toBe(false);
  });
});
