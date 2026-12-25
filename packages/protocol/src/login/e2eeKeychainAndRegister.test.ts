import { createCipheriv, createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { BaseClient } from "@vyline-dev/protocol/stack/base";
import { getSelfKeyByKeyId, invalidateSelfKeyCache } from "../e2ee/letterSealing.js";
import { createKeyPair, generateSharedSecret, xorHalves } from "../e2ee/primitives.js";
import { ensureValidE2EEIdentity } from "./ensureE2EE.js";

function buildEncryptedKeyChain(secretPriv: Buffer, serverPub: Buffer): Buffer {
  const shared = generateSharedSecret(secretPriv, serverPub);
  const aesKey = createHash("sha256")
    .update(Buffer.concat([shared, Buffer.from("Key")]))
    .digest();
  const aesIv = xorHalves(
    createHash("sha256")
      .update(Buffer.concat([shared, Buffer.from("IV")]))
      .digest(),
  );
  const cipher = createCipheriv("aes-256-cbc", aesKey, aesIv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(Buffer.alloc(32, 1)), cipher.final()]);
}

test("decodeE2EEKeyV1はencryptedKeyChain内の全有効世代の鍵を各keyIdで保存し最新鍵を返す（サーバ照合あり・JSON文字列e2eeInfo対応）", async () => {
  const base = new BaseClient({
    device: "IOSIPAD",
    fetch: async () => {
      throw new Error("unexpected network call");
    },
  });
  const serverPair = createKeyPair();
  const secretPair = createKeyPair();
  const oldKey = createKeyPair();
  const latestKey = createKeyPair();
  const encryptedKeyChain = buildEncryptedKeyChain(secretPair.privKey, serverPair.pubKey);

  base.thrift.readThriftStruct = (() => ({
    1: [
      { 2: 5530444, 4: oldKey.pubKey, 5: oldKey.privKey },
      { 2: 6115157, 4: latestKey.pubKey, 5: latestKey.privKey },
    ],
  })) as never;

  // サーバには最新鍵のみ残っており旧鍵はローテーション済みで一覧から外れているケースも検証
  base.talk.getE2EEPublicKeys = (async () => [
    { keyId: 6115157, keyData: latestKey.pubKey },
  ]) as never;

  // qrCodeLoginV2ForSecure の metaData["e2eeInfo"] と同じ JSON 文字列形式で渡す
  const e2eeInfoJson = JSON.stringify({
    keyId: 6115157,
    e2eeVersion: 1,
    publicKey: serverPair.pubKey.toString("base64"),
    encryptedKeyChain: encryptedKeyChain.toString("base64"),
  });

  const decoded = await base.e2ee.decodeE2EEKeyV1(e2eeInfoJson, secretPair.privKey);

  expect(decoded?.keyId).toBe(6115157);
  expect(Buffer.from(decoded!.pubKey).toString("base64")).toBe(latestKey.pubKey.toString("base64"));

  const storedOld = JSON.parse((await base.storage.get("e2eeKeys:5530444")) as string);
  const storedLatest = JSON.parse((await base.storage.get("e2eeKeys:6115157")) as string);
  expect(storedOld.pubKey).toBe(oldKey.pubKey.toString("base64"));
  expect(storedLatest.pubKey).toBe(latestKey.pubKey.toString("base64"));
});

test("ensureValidE2EEIdentityおよびregisterE2EEKeyPairはregisterE2EEPublicKeyに32バイト生Bufferを渡しThrift上で32Bバイナリになる", async () => {
  const mid = `u${"a".repeat(32)}`;
  const serverLatest = createKeyPair();
  let capturedWireBody: Uint8Array | null = null;
  const wireProbe = new BaseClient({
    device: "IOSIPAD",
    legy: { encrypted: false },
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input instanceof Request) {
        capturedWireBody = new Uint8Array(await input.arrayBuffer());
      } else if (init?.body instanceof Uint8Array) {
        capturedWireBody = init.body;
      }
      throw new Error("stop-after-wire-capture");
    },
  });
  wireProbe.authToken = "probe-token";

  const base = new BaseClient({
    device: "IOSIPAD",
    fetch: async () => {
      throw new Error("unexpected network call");
    },
  });
  base.profile = { mid } as NonNullable<BaseClient["profile"]>;

  let registeredKeyData: unknown;
  base.talk.getE2EEPublicKeys = async () =>
    [
      {
        version: 1,
        keyId: 6115157,
        keyData: serverLatest.pubKey,
        createdTime: Date.now(),
      },
    ] as never;
  base.talk.registerE2EEPublicKey = (async (args: { publicKey: { keyData: unknown } }) => {
    registeredKeyData = args.publicKey.keyData;
    return {
      version: 1,
      keyId: 6115200,
      keyData: args.publicKey.keyData,
      createdTime: Date.now(),
    };
  }) as never;

  const status = await ensureValidE2EEIdentity(base, { forceNewSenderKey: true });
  expect(status.ok).toBe(true);
  expect(status.keyId).toBe(6115200);
  expect(Buffer.isBuffer(registeredKeyData)).toBe(true);
  expect((registeredKeyData as Buffer).length).toBe(32);

  // 実 Thrift 送信パイプラインでも 44B base64 ではなく 32B 生バイト列がそのまま載ることを確認
  await wireProbe.talk
    .registerE2EEPublicKey({
      publicKey: {
        version: 1,
        keyId: 0,
        keyData: registeredKeyData as string,
        createdTime: 0,
      },
    })
    .catch(() => undefined);
  expect(capturedWireBody).not.toBeNull();
  expect(Buffer.from(capturedWireBody!).includes(registeredKeyData as Buffer)).toBe(true);
  expect(
    Buffer.from(capturedWireBody!).includes(
      Buffer.from((registeredKeyData as Buffer).toString("base64")),
    ),
  ).toBe(false);

  let pairKeyData: unknown;
  base.talk.registerE2EEPublicKey = (async (args: { publicKey: { keyData: unknown } }) => {
    pairKeyData = args.publicKey.keyData;
    return { version: 1, keyId: 6115201, keyData: args.publicKey.keyData, createdTime: 0 };
  }) as never;
  const pairRes = await base.e2ee.registerE2EEKeyPair();
  expect(pairRes?.keyId).toBe(6115201);
  expect(Buffer.isBuffer(pairKeyData)).toBe(true);
  expect((pairKeyData as Buffer).length).toBe(32);
});

test("getSelfKeyByKeyIdは未保存時のnullを恒久キャッシュせず、invalidateSelfKeyCacheでローテーション後の鍵を即反映する", async () => {
  const base = new BaseClient({
    device: "IOSIPAD",
    fetch: async () => {
      throw new Error("unexpected network call");
    },
  });
  expect(await getSelfKeyByKeyId(base, 9001)).toBeNull();

  const k1 = createKeyPair();
  await base.storage.set(
    "e2eeKeys:9001",
    JSON.stringify({
      keyId: 9001,
      privKey: k1.privKey.toString("base64"),
      pubKey: k1.pubKey.toString("base64"),
    }),
  );
  const loaded1 = await getSelfKeyByKeyId(base, 9001);
  expect(loaded1?.pubKey).toBe(k1.pubKey.toString("base64"));

  const k2 = createKeyPair();
  await base.storage.set(
    "e2eeKeys:9001",
    JSON.stringify({
      keyId: 9001,
      privKey: k2.privKey.toString("base64"),
      pubKey: k2.pubKey.toString("base64"),
    }),
  );
  invalidateSelfKeyCache(base, 9001);
  const loaded2 = await getSelfKeyByKeyId(base, 9001);
  expect(loaded2?.pubKey).toBe(k2.pubKey.toString("base64"));
});
