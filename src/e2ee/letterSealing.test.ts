import { describe, expect, test } from "bun:test";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { x25519 } from "@noble/curves/ed25519.js";
import {
  decryptLetterSealingMessage,
  encryptLetterSealingMessage,
  generateAAD,
} from "./letterSealing.js";
import {
  acceptPeerKeyChange,
  computePeerKeyFingerprint,
  formatKeyFingerprint,
  getPeerKeyChange,
  getPeerKeyPin,
  isPeerKeyChangedError,
  PeerKeyChangedError,
} from "./peerKeyPins.js";

const MY_MID = "u-self00000000000000000000000000000";
const PEER_MID = "u-peer00000000000000000000000000000";

type KeyMaterial = { privKey: string; pubKey: string; keyId: number };

function makePair(keyId: number): KeyMaterial & { privBuf: Buffer; pubBuf: Buffer } {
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

/** letterSealing.ts が依存する最小限の BaseClient スタブ */
function makeClient(opts: {
  myMid?: string;
  selfKeys: KeyMaterial[]; // keyId -> SelfKeyData として storage に入れる
  ownServerKeys: unknown[]; // getE2EEPublicKeys の戻り値 (named or 数値 field)
  peerPub?: { mid: string; keyId: number; keyData: Uint8Array }; // getE2EEPublicKey
  /** サーバが返す相手公開鍵の一覧。最新が negotiate の戻り。peerPub と併用可。 */
  peerKeys?: Array<{ keyId: number; pubBuf: Buffer }>;
  /** getE2EEPublicKey が keyId に対して返す公開鍵の上書き (すり替えの再現用) */
  peerKeyByIdOverride?: Map<number, Buffer>;
  /** レガシー非スコープキャッシュ e2eePublicKeys:{keyId} に仕込む値（L3 テスト用） */
  legacyPoison?: { keyId: number; pubKey: string };
}) {
  const myMid = opts.myMid ?? MY_MID;
  const latest = opts.selfKeys[opts.selfKeys.length - 1]!;
  const calls: { negotiate: number; getE2EEPublicKeys: number; getE2EEPublicKey: number } = {
    negotiate: 0,
    getE2EEPublicKeys: 0,
    getE2EEPublicKey: 0,
  };
  // storage は Map バック (ピン e2eePeerPins:{mid} 等の永続化をテスト可能にする)
  const store = new Map<string, string>();
  store.set(
    `e2eeKeys:${myMid}`,
    JSON.stringify({ privKey: latest.privKey, pubKey: latest.pubKey, keyId: latest.keyId }),
  );
  for (const k of opts.selfKeys) {
    store.set(
      `e2eeKeys:${k.keyId}`,
      JSON.stringify({ privKey: k.privKey, pubKey: k.pubKey, keyId: k.keyId }),
    );
  }
  const peerKeys: Array<{ keyId: number; pubBuf: Buffer }> = [
    ...(opts.peerKeys ?? []),
    ...(opts.peerPub
      ? [{ keyId: opts.peerPub.keyId, pubBuf: Buffer.from(opts.peerPub.keyData) }]
      : []),
  ];
  const peerById = new Map(peerKeys.map((k) => [k.keyId, k.pubBuf]));
  const client = {
    profile: { mid: myMid },
    storage: {
      get(k: string) {
        if (opts.legacyPoison && k === `e2eePublicKeys:${opts.legacyPoison.keyId}`) {
          return Promise.resolve(opts.legacyPoison.pubKey);
        }
        return Promise.resolve(store.get(k) ?? null);
      },
      set(k: string, v: string) {
        store.set(k, v);
        return Promise.resolve();
      },
      delete(k: string) {
        store.delete(k);
        return Promise.resolve();
      },
    },
    talk: {
      negotiateE2EEPublicKey() {
        calls.negotiate++;
        const latestPeer = peerKeys[peerKeys.length - 1];
        return Promise.resolve({
          specVersion: 2,
          publicKey: latestPeer ? { keyId: latestPeer.keyId, keyData: latestPeer.pubBuf } : null,
        });
      },
      getE2EEPublicKeys() {
        calls.getE2EEPublicKeys++;
        return Promise.resolve(opts.ownServerKeys);
      },
      getE2EEPublicKey(p: { mid: string; keyId: number }) {
        calls.getE2EEPublicKey++;
        const override = opts.peerKeyByIdOverride?.get(p.keyId);
        if (override) return Promise.resolve({ keyId: p.keyId, keyData: override });
        if (opts.peerPub && p.mid === opts.peerPub.mid && p.keyId === opts.peerPub.keyId) {
          return Promise.resolve({ keyId: p.keyId, keyData: opts.peerPub.keyData });
        }
        if (p.mid === PEER_MID) {
          const buf = peerById.get(p.keyId);
          if (buf) return Promise.resolve({ keyId: p.keyId, keyData: buf });
        }
        // 自分宛コピー復号時は自分の公開鍵を返す
        const own = opts.ownServerKeys.find((k) => (k as { keyId?: number }).keyId === p.keyId) as
          | { keyId: number; keyData: Uint8Array }
          | undefined;
        if (p.mid === myMid && own)
          return Promise.resolve({ keyId: own.keyId, keyData: own.keyData });
        throw new Error(`no key ${p.mid}:${p.keyId}`);
      },
    },
    getToType() {
      return 0;
    },
    log() {},
  };
  return {
    client: client as never,
    calls,
    store,
    /** テスト中にサーバの相手鍵を差し替える (ローテーション / すり替えの再現) */
    setPeerKeys(keys: Array<{ keyId: number; pubBuf: Buffer }>) {
      peerKeys.length = 0;
      peerKeys.push(...keys);
      peerById.clear();
      for (const k of keys) peerById.set(k.keyId, k.pubBuf);
    },
  };
}

describe("encryptLetterSealingMessage", () => {
  test("相手向けタプル + 自分の他端末向けタプルを chunks に連結する", async () => {
    const sender = makePair(10);
    const iphone = makePair(11); // 自分の iPhone の公開鍵（秘密鍵は Vyline に無い）
    const peer = makePair(20);
    const { client } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [
        { keyId: sender.keyId, keyData: sender.pubBuf },
        { keyId: iphone.keyId, keyData: iphone.pubBuf },
      ],
      peerPub: { mid: PEER_MID, keyId: peer.keyId, keyData: peer.pubBuf },
    });

    const env = await encryptLetterSealingMessage(client, {
      to: PEER_MID,
      from: MY_MID,
      contentType: 0,
      payload: { text: "hello" },
    });

    expect(env.chunks.length).toBe(10);
    // tuple2: senderKeyId = 送信端末, receiverKeyId = iPhone の keyId
    expect(env.chunks[8]?.readInt32BE(0)).toBe(sender.keyId);
    expect(env.chunks[9]?.readInt32BE(0)).toBe(iphone.keyId);
  });

  test("getE2EEPublicKeys が数値 field でも他端末コピーを付ける", async () => {
    const sender = makePair(10);
    const iphone = makePair(11);
    const peer = makePair(20);
    const { client } = makeClient({
      selfKeys: [sender],
      // thrift 数値 field 形式 ("2"=keyId, "4"=keyData)
      ownServerKeys: [
        { 2: sender.keyId, 4: sender.pubBuf },
        { 2: iphone.keyId, 4: iphone.pubBuf },
      ],
      peerPub: { mid: PEER_MID, keyId: peer.keyId, keyData: peer.pubBuf },
    });
    const env = await encryptLetterSealingMessage(client, {
      to: PEER_MID,
      from: MY_MID,
      contentType: 0,
      payload: { text: "hello" },
    });
    expect(env.chunks.length).toBe(10);
    expect(env.chunks[9]?.readInt32BE(0)).toBe(iphone.keyId);
  });

  test("keyData が文字列形式 (UTF-8/base64) でも他端末コピーを付ける", async () => {
    const sender = makePair(10);
    // UTF-8 として有効なバイト列の公開鍵 (thrift が文字列化するケース)
    const iphonePubUtf8 = Buffer.from("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    const ipad = makePair(12); // base64 文字列で返るケース
    const peer = makePair(20);
    const { client } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [
        { keyId: sender.keyId, keyData: sender.pubBuf },
        { keyId: 11, keyData: iphonePubUtf8.toString("utf8") },
        { keyId: ipad.keyId, keyData: ipad.pubKey },
      ],
      peerPub: { mid: PEER_MID, keyId: peer.keyId, keyData: peer.pubBuf },
    });
    const env = await encryptLetterSealingMessage(client, {
      to: PEER_MID,
      from: MY_MID,
      contentType: 0,
      payload: { text: "hello" },
    });
    expect(env.chunks.length).toBe(15);
    expect(env.chunks[9]?.readInt32BE(0)).toBe(11);
    expect(env.chunks[14]?.readInt32BE(0)).toBe(ipad.keyId);

    // base64 文字列で届いた公開鍵でも、その端末は自分宛コピーを復号できる
    const { client: ipadClient } = makeClient({
      selfKeys: [ipad],
      ownServerKeys: [
        { keyId: sender.keyId, keyData: sender.pubBuf },
        { keyId: ipad.keyId, keyData: ipad.pubBuf },
      ],
    });
    const res = await decryptLetterSealingMessage(ipadClient, {
      to: PEER_MID,
      from: MY_MID,
      isSelf: true,
      chunks: env.chunks,
      contentType: 0,
    });
    expect(res.json).toEqual({ text: "hello" });
  });

  test("他の自分端末が無ければ従来どおり 5 要素のみ", async () => {
    const sender = makePair(10);
    const peer = makePair(20);
    const { client } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [{ keyId: sender.keyId, keyData: sender.pubBuf }],
      peerPub: { mid: PEER_MID, keyId: peer.keyId, keyData: peer.pubBuf },
    });
    const env = await encryptLetterSealingMessage(client, {
      to: PEER_MID,
      from: MY_MID,
      contentType: 0,
      payload: { text: "hello" },
    });
    expect(env.chunks.length).toBe(5);
  });
});

describe("decryptLetterSealingMessage", () => {
  test("送信端末は従来どおり復号できる", async () => {
    const sender = makePair(10);
    const iphone = makePair(11);
    const peer = makePair(20);
    const { client } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [
        { keyId: sender.keyId, keyData: sender.pubBuf },
        { keyId: iphone.keyId, keyData: iphone.pubBuf },
      ],
      peerPub: { mid: PEER_MID, keyId: peer.keyId, keyData: peer.pubBuf },
    });
    const env = await encryptLetterSealingMessage(client, {
      to: PEER_MID,
      from: MY_MID,
      contentType: 0,
      payload: { text: "hello" },
    });
    const res = await decryptLetterSealingMessage(client, {
      to: PEER_MID,
      from: MY_MID,
      isSelf: true,
      chunks: env.chunks,
      contentType: 0,
    });
    expect(res.json).toEqual({ text: "hello" });
  });

  test("自分の他端末 (iPhone 側) が自分宛コピーのタプルで復号できる", async () => {
    const sender = makePair(10); // PC(Vyline) の鍵 — iPhone 側は公開鍵のみ知る
    const iphone = makePair(11);
    const peer = makePair(20);
    // 送信側: PC + iPhone の両方の公開鍵を持つ
    const { client: sendClient } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [
        { keyId: sender.keyId, keyData: sender.pubBuf },
        { keyId: iphone.keyId, keyData: iphone.pubBuf },
      ],
      peerPub: { mid: PEER_MID, keyId: peer.keyId, keyData: peer.pubBuf },
    });
    const env = await encryptLetterSealingMessage(sendClient, {
      to: PEER_MID,
      from: MY_MID,
      contentType: 0,
      payload: { text: "hello" },
    });

    // 受信側: iPhone だけの秘密鍵を持つ端末（sender の秘密鍵は無い）
    const { client: iphoneClient } = makeClient({
      selfKeys: [iphone],
      ownServerKeys: [
        { keyId: sender.keyId, keyData: sender.pubBuf },
        { keyId: iphone.keyId, keyData: iphone.pubBuf },
      ],
    });
    const res = await decryptLetterSealingMessage(iphoneClient, {
      to: PEER_MID,
      from: MY_MID,
      isSelf: true,
      chunks: env.chunks,
      contentType: 0,
    });
    expect(res.json).toEqual({ text: "hello" });
  });

  test("レガシー e2eePublicKeys:{keyId} は読まない（L3）", async () => {
    const sender = makePair(10);
    const peer = makePair(20);
    const wrong = makePair(99);
    // 送信側: peer が自分宛に送る
    const { client: sendClient } = makeClient({
      myMid: PEER_MID,
      selfKeys: [peer],
      ownServerKeys: [{ keyId: peer.keyId, keyData: peer.pubBuf }],
      peerPub: { mid: MY_MID, keyId: sender.keyId, keyData: sender.pubBuf },
    });
    const env = await encryptLetterSealingMessage(sendClient, {
      to: MY_MID,
      from: PEER_MID,
      contentType: 0,
      payload: { text: "hello" },
    });
    // 受信側: 旧キャッシュに別人の公開鍵を仕込む。旧コードはこれを使って
    // GCM 認証に失敗していた。修正後は by-id RPC の正しい鍵で復号できる。
    const { client, calls } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [{ keyId: sender.keyId, keyData: sender.pubBuf }],
      peerPub: { mid: PEER_MID, keyId: peer.keyId, keyData: peer.pubBuf },
      legacyPoison: { keyId: peer.keyId, pubKey: wrong.pubKey },
    });
    const res = await decryptLetterSealingMessage(client, {
      to: MY_MID,
      from: PEER_MID,
      isSelf: false,
      chunks: env.chunks,
      contentType: 0,
    });
    expect(res.json).toEqual({ text: "hello" });
    expect(calls.getE2EEPublicKey).toBeGreaterThan(0);
  });
});

describe("不正な公開鍵 (共有鍵が全ゼロになる)", () => {
  const ZERO_KEY = Buffer.alloc(32);
  const int4 = (v: number) => {
    const b = Buffer.alloc(4);
    b.writeInt32BE(v);
    return b;
  };

  test("相手の鍵が不正なら専用のエラーで止め、ピンは変えない", async () => {
    const peer = makePair(20);
    const { client, store, setPeerKeys } = makeClient({
      selfKeys: [makePair(10)],
      ownServerKeys: [],
    });
    const send = () =>
      encryptLetterSealingMessage(client, {
        to: PEER_MID,
        from: MY_MID,
        contentType: 0,
        payload: { text: "hello" },
      });
    const invalid = { code: "E2EE_PEER_KEY_INVALID" };
    const pinKey = `e2eePeerPins:${PEER_MID}`;

    for (const pubBuf of [ZERO_KEY, Buffer.alloc(31, 9)]) {
      setPeerKeys([{ keyId: 20, pubBuf }]);
      await expect(send()).rejects.toMatchObject(invalid);
      expect(store.has(pinKey)).toBe(false);
    }

    setPeerKeys([peer]);
    await send();
    const pin = store.get(pinKey);
    expect(pin).toBeDefined();
    setPeerKeys([{ keyId: 21, pubBuf: ZERO_KEY }]);
    await expect(send()).rejects.toMatchObject(invalid);
    expect(store.get(pinKey)).toBe(pin);
  });

  test("相手の鍵が空なら不正な鍵とは扱わず、ピン留め済みなら鍵の変更で止める", async () => {
    const { client, setPeerKeys } = makeClient({ selfKeys: [makePair(10)], ownServerKeys: [] });
    const send = (to: string) =>
      encryptLetterSealingMessage(client, {
        to,
        from: MY_MID,
        contentType: 0,
        payload: { text: "hello" },
      });
    const empty = { keyId: 21, pubBuf: Buffer.alloc(0) };

    setPeerKeys([empty]);
    await expect(send("u-other")).rejects.not.toHaveProperty("code");

    setPeerKeys([makePair(20)]);
    await send(PEER_MID);
    setPeerKeys([empty]);
    await expect(send(PEER_MID)).rejects.toMatchObject({ code: "E2EE_PEER_KEY_CHANGED" });
  });

  test("自分の他端末の鍵が 1 つ不正でも、残りの端末向けコピーは付ける", async () => {
    const sender = makePair(10);
    const ipad = makePair(12);
    const peer = makePair(20);
    const { client } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [
        { keyId: 11, keyData: ZERO_KEY },
        { keyId: ipad.keyId, keyData: ipad.pubBuf },
      ],
      peerPub: { mid: PEER_MID, keyId: peer.keyId, keyData: peer.pubBuf },
    });
    const env = await encryptLetterSealingMessage(client, {
      to: PEER_MID,
      from: MY_MID,
      contentType: 0,
      payload: { text: "hello" },
    });
    expect(env.chunks.length).toBe(10);
    expect(env.chunks[9]?.readInt32BE(0)).toBe(ipad.keyId);
  });

  test("全ゼロの共有鍵で作られたメッセージは受け付けず、鍵もピン留めしない", async () => {
    const self = makePair(10);
    const { client, store } = makeClient({
      selfKeys: [self],
      ownServerKeys: [{ keyId: self.keyId, keyData: self.pubBuf }],
      peerPub: { mid: PEER_MID, keyId: 20, keyData: ZERO_KEY },
    });
    const salt = randomBytes(16);
    const nonce = randomBytes(12);
    const key = createHash("sha256").update(ZERO_KEY).update(salt).update("Key").digest();
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(generateAAD(MY_MID, PEER_MID, 20, self.keyId, 2, 0));
    const body = Buffer.concat([cipher.update('{"text":"forged"}'), cipher.final()]);
    const received = decryptLetterSealingMessage(client, {
      to: MY_MID,
      from: PEER_MID,
      isSelf: false,
      chunks: [salt, Buffer.concat([body, cipher.getAuthTag()]), nonce, int4(20), int4(self.keyId)],
      contentType: 0,
    });
    await expect(received).rejects.toThrow("unable to authenticate");
    expect(store.has(`e2eePeerPins:${PEER_MID}`)).toBe(false);
  });
});

describe("peer key TOFU pinning (H2)", () => {
  const sendText = (client: never) =>
    encryptLetterSealingMessage(client, {
      to: PEER_MID,
      from: MY_MID,
      contentType: 0,
      payload: { text: "hello" },
    });

  test("初回送信で相手公開鍵をピン留めする", async () => {
    const sender = makePair(10);
    const peer = makePair(20);
    const { client, store } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [{ keyId: sender.keyId, keyData: sender.pubBuf }],
      peerPub: { mid: PEER_MID, keyId: peer.keyId, keyData: peer.pubBuf },
    });
    await sendText(client);
    const pin = await getPeerKeyPin(client, PEER_MID);
    expect(pin?.keyId).toBe(peer.keyId);
    expect(pin?.fingerprint).toBe(computePeerKeyFingerprint(peer.pubBuf));
    expect(store.get(`e2eePeerPins:${PEER_MID}`)).toContain(`"keyId":${peer.keyId}`);
  });

  test("ピンと一致する鍵での送信は通る", async () => {
    const sender = makePair(10);
    const peer = makePair(20);
    const { client } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [{ keyId: sender.keyId, keyData: sender.pubBuf }],
      peerPub: { mid: PEER_MID, keyId: peer.keyId, keyData: peer.pubBuf },
    });
    const first = await sendText(client);
    const second = await sendText(client);
    expect(first.chunks.length).toBe(5);
    expect(second.chunks.length).toBe(5);
    // 2 回目は receiverKeyId が同じ
    expect(second.chunks[4]?.readInt32BE(0)).toBe(peer.keyId);
  });

  test("ピンと違う鍵での送信は PeerKeyChangedError で止まり、ピンは変わらない", async () => {
    const sender = makePair(10);
    const peerOld = makePair(20);
    const peerNew = makePair(21);
    const { client, setPeerKeys } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [{ keyId: sender.keyId, keyData: sender.pubBuf }],
      peerPub: { mid: PEER_MID, keyId: peerOld.keyId, keyData: peerOld.pubBuf },
    });
    await sendText(client);

    // 相手が鍵を変更 (再インストール等) — サーバは新鍵を返す
    setPeerKeys([{ keyId: peerNew.keyId, pubBuf: peerNew.pubBuf }]);
    let thrown: unknown;
    try {
      await sendText(client);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(PeerKeyChangedError);
    expect(isPeerKeyChangedError(thrown)).toBe(true);
    const err = thrown as PeerKeyChangedError;
    expect(err.code).toBe("E2EE_PEER_KEY_CHANGED");
    expect(err.oldKeyId).toBe(peerOld.keyId);
    expect(err.newKeyId).toBe(peerNew.keyId);
    expect(err.oldFingerprint).toBe(computePeerKeyFingerprint(peerOld.pubBuf));
    expect(err.newFingerprint).toBe(computePeerKeyFingerprint(peerNew.pubBuf));
    // ピンは旧鍵のまま
    const pin = await getPeerKeyPin(client, PEER_MID);
    expect(pin?.keyId).toBe(peerOld.keyId);
    // 変更は記録され、未確認のまま
    const change = await getPeerKeyChange(client, PEER_MID);
    expect(change?.oldKeyId).toBe(peerOld.keyId);
    expect(change?.newKeyId).toBe(peerNew.keyId);
    expect(change?.acknowledged).toBe(false);
  });

  test("ユーザー確認 (acceptPeerKeyChange) 後は新鍵で送信できる", async () => {
    const sender = makePair(10);
    const peerOld = makePair(20);
    const peerNew = makePair(21);
    const { client, setPeerKeys } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [{ keyId: sender.keyId, keyData: sender.pubBuf }],
      peerPub: { mid: PEER_MID, keyId: peerOld.keyId, keyData: peerOld.pubBuf },
    });
    await sendText(client);
    setPeerKeys([{ keyId: peerNew.keyId, pubBuf: peerNew.pubBuf }]);
    await expect(sendText(client)).rejects.toBeInstanceOf(PeerKeyChangedError);

    // 確認したフィンガープリントと違う鍵なら受け入れない
    await expect(
      acceptPeerKeyChange(client, PEER_MID, computePeerKeyFingerprint(peerOld.pubBuf)),
    ).rejects.toThrow("no longer matches");
    expect((await getPeerKeyPin(client, PEER_MID))?.keyId).toBe(peerOld.keyId);

    // 正しいフィンガープリントで確認すれば新鍵で送れる
    const accepted = await acceptPeerKeyChange(
      client,
      PEER_MID,
      computePeerKeyFingerprint(peerNew.pubBuf),
    );
    expect(accepted.pin?.keyId).toBe(peerNew.keyId);
    const env = await sendText(client);
    expect(env.chunks[4]?.readInt32BE(0)).toBe(peerNew.keyId);
    expect((await getPeerKeyChange(client, PEER_MID))?.acknowledged).toBe(true);
  });

  test("受信: 正当にローテーションした新鍵での復号成功でピンが更新され、変更が記録される", async () => {
    const sender = makePair(10);
    const peerOld = makePair(20);
    const peerNew = makePair(21);
    // 送信側 (相手): 旧鍵で暗号化
    const { client: sendClientOld } = makeClient({
      myMid: PEER_MID,
      selfKeys: [peerOld],
      ownServerKeys: [{ keyId: peerOld.keyId, keyData: peerOld.pubBuf }],
      peerPub: { mid: MY_MID, keyId: sender.keyId, keyData: sender.pubBuf },
    });
    const envOld = await encryptLetterSealingMessage(sendClientOld, {
      to: MY_MID,
      from: PEER_MID,
      contentType: 0,
      payload: { text: "old" },
    });
    // 受信側 (自分): 旧鍵で復号 → ピン留め
    const { client, setPeerKeys } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [{ keyId: sender.keyId, keyData: sender.pubBuf }],
      peerPub: { mid: PEER_MID, keyId: peerOld.keyId, keyData: peerOld.pubBuf },
    });
    const resOld = await decryptLetterSealingMessage(client, {
      to: MY_MID,
      from: PEER_MID,
      isSelf: false,
      chunks: envOld.chunks,
      contentType: 0,
    });
    expect(resOld.json).toEqual({ text: "old" });
    expect((await getPeerKeyPin(client, PEER_MID))?.keyId).toBe(peerOld.keyId);

    // 相手が新鍵へローテーションし、新鍵で暗号化したメッセージを受信
    const { client: sendClientNew } = makeClient({
      myMid: PEER_MID,
      selfKeys: [peerNew],
      ownServerKeys: [{ keyId: peerNew.keyId, keyData: peerNew.pubBuf }],
      peerPub: { mid: MY_MID, keyId: sender.keyId, keyData: sender.pubBuf },
    });
    const envNew = await encryptLetterSealingMessage(sendClientNew, {
      to: MY_MID,
      from: PEER_MID,
      contentType: 0,
      payload: { text: "new" },
    });
    setPeerKeys([{ keyId: peerNew.keyId, pubBuf: peerNew.pubBuf }]);
    const resNew = await decryptLetterSealingMessage(client, {
      to: MY_MID,
      from: PEER_MID,
      isSelf: false,
      chunks: envNew.chunks,
      contentType: 0,
    });
    expect(resNew.json).toEqual({ text: "new" });
    const pin = await getPeerKeyPin(client, PEER_MID);
    expect(pin?.keyId).toBe(peerNew.keyId);
    expect(pin?.fingerprint).toBe(computePeerKeyFingerprint(peerNew.pubBuf));
    const change = await getPeerKeyChange(client, PEER_MID);
    expect(change?.oldKeyId).toBe(peerOld.keyId);
    expect(change?.newKeyId).toBe(peerNew.keyId);
    expect(change?.acknowledged).toBe(false);
  });

  test("受信: すり替えられた鍵では復号に失敗し、ピンは変わらない", async () => {
    const sender = makePair(10);
    const peer = makePair(20);
    const attacker = makePair(99);
    // 受信側: 旧鍵で復号してピンを作る
    const { client, store } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [{ keyId: sender.keyId, keyData: sender.pubBuf }],
      peerPub: { mid: PEER_MID, keyId: peer.keyId, keyData: peer.pubBuf },
    });
    const { client: peerClient } = makeClient({
      myMid: PEER_MID,
      selfKeys: [peer],
      ownServerKeys: [{ keyId: peer.keyId, keyData: peer.pubBuf }],
      peerPub: { mid: MY_MID, keyId: sender.keyId, keyData: sender.pubBuf },
    });
    const env = await encryptLetterSealingMessage(peerClient, {
      to: MY_MID,
      from: PEER_MID,
      contentType: 0,
      payload: { text: "hello" },
    });
    const first = await decryptLetterSealingMessage(client, {
      to: MY_MID,
      from: PEER_MID,
      isSelf: false,
      chunks: env.chunks,
      contentType: 0,
    });
    expect(first.json).toEqual({ text: "hello" });
    expect((await getPeerKeyPin(client, PEER_MID))?.keyId).toBe(peer.keyId);

    // サーバが同じ keyId で攻撃者の公開鍵を返す (すり替え)。復号は GCM で失敗する。
    // ただし scoped キャッシュに旧鍵が残っているとそれが使われるため、
    // キャッシュを消してからすり替え鍵で復号を試みる。
    store.delete(`e2eePublicKeys:peer:${PEER_MID}:${peer.keyId}`);
    const { client: swappedClient, store: swappedStore } = makeClient({
      selfKeys: [sender],
      ownServerKeys: [{ keyId: sender.keyId, keyData: sender.pubBuf }],
      peerPub: { mid: PEER_MID, keyId: peer.keyId, keyData: peer.pubBuf },
      peerKeyByIdOverride: new Map([[peer.keyId, attacker.pubBuf]]),
    });
    // ピンを引き継ぐ (同一アカウントの storage 相当)
    for (const [k, v] of store) swappedStore.set(k, v);
    await expect(
      decryptLetterSealingMessage(swappedClient, {
        to: MY_MID,
        from: PEER_MID,
        isSelf: false,
        chunks: env.chunks,
        contentType: 0,
      }),
    ).rejects.toThrow();
    // ピンは旧鍵のまま (すり替え鍵への更新は起きない)
    const pin = await getPeerKeyPin(swappedClient, PEER_MID);
    expect(pin?.keyId).toBe(peer.keyId);
  });

  test("フィンガープリントは 4 文字区切りで表示できる", () => {
    expect(formatKeyFingerprint("abcdef0123456789")).toBe("abcd ef01 2345 6789");
    expect(computePeerKeyFingerprint(Buffer.from("x"))).toHaveLength(64);
  });
});
