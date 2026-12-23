import { Buffer } from "node:buffer";
import {
  type KeyObject,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  randomBytes,
} from "node:crypto";

// 32 バイトの生の鍵を node:crypto に渡すための DER の前置き (RFC 8410)
const PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");
const SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");

function toDer(prefix: Buffer, key: Uint8Array): Buffer {
  // 長すぎる鍵は node:crypto では余りが無視されて通るので、ここで止める
  if (key.length !== 32) throw new Error(`x25519: key must be 32 bytes, got ${key.length}`);
  return Buffer.concat([prefix, key]);
}

function privateKeyObject(privKey: Uint8Array): KeyObject {
  return createPrivateKey({ key: toDer(PKCS8_PREFIX, privKey), format: "der", type: "pkcs8" });
}

/** 秘密鍵から公開鍵を導出する */
export function x25519PublicKey(privKey: Uint8Array): Buffer {
  const spki = createPublicKey(privateKeyObject(privKey)).export({ format: "der", type: "spki" });
  return Buffer.from(spki.subarray(SPKI_PREFIX.length));
}

export function x25519KeyPair(): { privKey: Buffer; pubKey: Buffer } {
  const privKey = randomBytes(32);
  return { privKey, pubKey: x25519PublicKey(privKey) };
}

/** ECDH の共有鍵。全ゼロになる不正な公開鍵 (小さい位数の点) では例外を投げる */
export function x25519SharedSecret(privKey: Uint8Array, pubKey: Uint8Array): Buffer {
  return diffieHellman({
    privateKey: privateKeyObject(privKey),
    publicKey: createPublicKey({ key: toDer(SPKI_PREFIX, pubKey), format: "der", type: "spki" }),
  });
}

/**
 * 相手公開鍵が不正 (共有鍵が全ゼロになる、または長さが違う) なときに投げる。
 * 平文にも落とさず送信を止めるための合図で、呼び出し側は code で見分ける。
 */
export class InvalidPeerKeyError extends Error {
  readonly code = "E2EE_PEER_KEY_INVALID";

  constructor(mid: string, keyId: number) {
    super(`E2EE_PEER_KEY_INVALID: invalid peer public key for ${mid} (keyId ${keyId})`);
    this.name = "InvalidPeerKeyError";
  }
}

/** 不正な公開鍵はどの秘密鍵とでも失敗するので、乱数の鍵で確かめる。鍵が空のときは何もしない */
export function assertPeerPublicKey(mid: string, keyId: number, pubKey: Uint8Array): void {
  if (pubKey.length === 0) return;
  try {
    x25519SharedSecret(randomBytes(32), pubKey);
  } catch {
    throw new InvalidPeerKeyError(mid, keyId);
  }
}
