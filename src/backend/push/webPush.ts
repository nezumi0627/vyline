/**
 * webPush.ts
 *
 * Web Push (RFC 8291 aes128gcm) と VAPID (RFC 8292) の最小実装。
 * Bun の node:crypto 実装に依存する。外部ライブラリは追加しない。
 */
import {
  createCipheriv,
  createECDH,
  createHmac,
  createPrivateKey,
  createSign,
  generateKeyPairSync,
  randomBytes,
  type webcrypto,
} from "node:crypto";

export interface VapidKeys {
  /** base64url の非圧縮公開鍵 (65 bytes)。フロントへ配る。 */
  publicKey: string;
  /** 秘密鍵 (JWK)。サーバーのデータディレクトリにのみ保存する。 */
  privateJwk: webcrypto.JsonWebKey;
}

interface PushSubscriptionLike {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export function generateVapidKeys(): VapidKeys {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pubJwk = publicKey.export({ format: "jwk" }) as webcrypto.JsonWebKey;
  const rawPublic = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(String(pubJwk.x), "base64url"),
    Buffer.from(String(pubJwk.y), "base64url"),
  ]);
  return {
    publicKey: rawPublic.toString("base64url"),
    privateJwk: privateKey.export({ format: "jwk" }) as webcrypto.JsonWebKey,
  };
}

function base64urlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

/** ECDSA の署名は DER 形式で返るため、JOSE 形式 (r || s) へ変換する。 */
function derToJose(der: Buffer, size: number): Buffer {
  let offset = 2; // SEQUENCE tag + length
  if (der[1]! > 0x7f) offset += der[1]! - 0x80;
  const readInteger = (): Buffer => {
    const length = der[offset + 1]!;
    let start = offset + 2;
    let value = der.subarray(start, start + length);
    offset = start + length;
    while (value.length > size && value[0] === 0) value = value.subarray(1);
    if (value.length < size) value = Buffer.concat([Buffer.alloc(size - value.length), value]);
    return value;
  };
  const r = readInteger();
  const s = readInteger();
  return Buffer.concat([r, s]);
}

function signVapidJwt(privateJwk: webcrypto.JsonWebKey, audience: string, subject: string): string {
  const signingInput = `${base64urlJson({ typ: "JWT", alg: "ES256" })}.${base64urlJson({
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: subject,
  })}`;
  const key = createPrivateKey({ key: privateJwk, format: "jwk" });
  const signer = createSign("SHA256");
  signer.update(signingInput);
  const der = signer.sign(key);
  return `${signingInput}.${derToJose(der, 32).toString("base64url")}`;
}

/** HKDF-SHA256 (extract + expand)。必要長が 32 バイト以下である前提で1ブロックだけ展開する。 */
function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, length: number): Buffer {
  const prk = createHmac("sha256", salt).update(ikm).digest();
  const out = createHmac("sha256", prk)
    .update(Buffer.concat([info, Buffer.from([0x01])]))
    .digest();
  return out.subarray(0, length);
}

function encryptPayload(uaPublicB64: string, authB64: string, payload: string): Buffer {
  const uaPublic = Buffer.from(uaPublicB64, "base64url");
  const authSecret = Buffer.from(authB64, "base64url");
  const ephemeral = createECDH("prime256v1");
  ephemeral.generateKeys();
  const ephemeralPublic = ephemeral.getPublicKey(null, "uncompressed") as Buffer;
  const sharedSecret = ephemeral.computeSecret(uaPublic);
  const salt = randomBytes(16);
  const ikm = hkdf(
    authSecret,
    sharedSecret,
    Buffer.concat([Buffer.from("WebPush: info\0", "utf8"), uaPublic, ephemeralPublic]),
    32,
  );
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // aes128gcm の平文末尾は padding delimiter (0x02 = 最終レコード)。
  const plain = Buffer.concat([Buffer.from(payload, "utf8"), Buffer.from([0x02])]);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(ephemeralPublic.length, 20);
  return Buffer.concat([header, ephemeralPublic, encrypted]);
}

/**
 * Web Push の宛先はブラウザの PushManager が発行する正規のプッシュ
 * サービスでなければならない。任意の URL を受け付けると、購読 API が
 * バックエンドから内部/外部サービスへ POST する SSRF の踏み台になる。
 */
const PUSH_SERVICE_HOSTS = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);
const PUSH_SERVICE_HOST_SUFFIXES = [".notify.windows.com"];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:") return false;
    return (
      PUSH_SERVICE_HOSTS.has(url.hostname) ||
      PUSH_SERVICE_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix))
    );
  } catch {
    return false;
  }
}

export async function sendWebPush(
  subscription: PushSubscriptionLike,
  payload: string,
  vapid: VapidKeys,
  subject: string,
): Promise<{ status: number }> {
  const endpoint = new URL(subscription.endpoint);
  const jwt = signVapidJwt(vapid.privateJwk, endpoint.origin, subject);
  const body = encryptPayload(subscription.keys.p256dh, subscription.keys.auth, payload);
  const res = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "aes128gcm",
      TTL: "86400",
      Authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
    },
    body: new Uint8Array(body),
  });
  return { status: res.status };
}
