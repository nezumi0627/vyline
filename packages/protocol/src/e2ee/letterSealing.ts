/**
 * e2ee/letterSealing.ts — LINE "Letter Sealing" (E2EE) の Vyline 自前実装
 *
 * "Letter Sealing" は LINE 公式の E2EE 機能のブランド名。native 側 (unpacked_LINE.exe)
 * を検索しても専用クラスとしては存在せず、UI 文言リソースキー
 * `AuthorizeE2eeAboutLetterSealing` としてのみ見つかる
 * (source/desktop/recovered/native-search/LetterSealing/strings.json)。
 * 実体は native 側 `line::ChatSecurityServiceImpl::{encrypt,decrypt}E2EEMessageInternal`
 * (source/desktop/recovered/src/native/sendMessage/README.md) に相当し、
 * これは Vyline protocol の `E2EE` クラスと構造的に対応する
 * (spec version 0/1 チェック、contentType 分岐、AES-256-GCM 16byte タグ等)。
 *
 * 本モジュールはその暗号化/復号アルゴリズムを Vyline 自身のコードとして持つ。
 * アルゴリズム自体はサーバー/公式クライアントとの相互運用性のため変更しない
 * (salt=16B, nonce=12B, AES-256-GCM, AAD = to+from+senderKeyId+receiverKeyId+specVersion+contentType)。
 * プロトコルスタックとの違いは鍵解決層のみ:
 *
 * - 送信: 自己鍵は ensureValidE2EEIdentity が整えた `e2eeKeys:{mid}` を使用
 * - グループ受信: プロトコルスタックの単一キャッシュではなく Vyline の by-id 多重キャッシュ
 *   (login/groupE2EE.ts) を優先して解決する → 履歴・他端末との整合性を保つ
 *
 * これにより sendMessage は「e2ee:true を渡してプロトコルスタック内部の再帰的
 * encrypt-then-resend に任せる」実装から、「chunks を自前で組み立てて
 * 1回で送る」明示的な実装に置き換わる (service/lineService.ts sendMessage 参照)。
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { Client } from "@vyline-dev/protocol/stack";
import type { BaseClient } from "@vyline-dev/protocol/stack/base";
import { x25519SharedSecret } from "../../stack/base/e2ee/x25519.js";
import { ensureGroupKeyById, loadGroupKey } from "../login/groupE2EE.js";
import { peerPubCacheKey } from "./pubCacheKeys.js";
import {
  confirmPeerKeyAfterDecrypt,
  InvalidPeerKeyError,
  verifyPeerKeyForSend,
} from "./peerKeyPins.js";

export { selfPubCacheKey, peerPubCacheKey } from "./pubCacheKeys.js";

type AnyClient = Client | BaseClient;

/** Desktop は起動時に鍵をメモリ常駐 — storage I/O を避けるプロセス内キャッシュ */
const selfKeyMemByClient = new WeakMap<BaseClient, Map<number, SelfKeyData>>();
const peerPubMemByClient = new WeakMap<BaseClient, Map<string, Buffer>>();
/** E2EE 非対応 MID（公式アカウント等）を短時間キャッシュし、履歴 fetch のたびに negotiate を繰り返さない */
const NO_E2EE_PEER_TTL_MS = Number(process.env.VYLINE_NO_E2EE_PEER_TTL_MS ?? 300_000);
const noE2eePeerCache = new Map<string, number>();

function asBase(client: AnyClient): BaseClient {
  return "base" in client ? (client as Client).base : (client as BaseClient);
}

/** LINE ContentType enum の一部 (E2EE 対応分のみ)。 */
export const LETTER_SEALING_CONTENT_TYPE = {
  TEXT: 0,
  LOCATION: 15,
} as const;

export interface SelfKeyData {
  keyId: number;
  privKey: string; // base64
  pubKey: string; // base64
}

// ─── crypto primitives (protocol base/e2ee/mod.ts と bit-for-bit 互換) ────

function getIntBytes(i: number): Buffer {
  // プロトコルスタックは DataView.setInt32(0, i) を引数省略で呼ぶ = big-endian
  const buf = Buffer.alloc(4);
  buf.writeInt32BE(i, 0);
  return buf;
}

function byte2int(buf: Buffer): number {
  let v = 0;
  for (const b of buf) v = v * 256 + b;
  return v;
}

function sha256Concat(...parts: (string | Buffer)[]): Buffer {
  const hash = createHash("sha256");
  for (const p of parts) hash.update(typeof p === "string" ? Buffer.from(p) : p);
  return hash.digest();
}

/** Curve25519 ECDH 共有鍵。共有鍵が全ゼロになる不正な公開鍵 (小さい位数の点) では例外を投げる */
export function generateSharedSecret(privKey: Buffer, pubKey: Buffer): Buffer {
  return x25519SharedSecret(privKey, pubKey);
}

/** 不正な鍵なら null。複数の鍵を順に試すとき、1 つの不正な鍵で残りまで止めないために使う */
function trySharedSecret(privKey: Buffer, pubKey: Buffer): Buffer | null {
  try {
    return generateSharedSecret(privKey, pubKey);
  } catch {
    return null;
  }
}

export function generateAAD(
  to: string,
  from: string,
  senderKeyId: number,
  receiverKeyId: number,
  specVersion = 2,
  contentType = 0,
): Buffer {
  return Buffer.concat([
    Buffer.from(to),
    Buffer.from(from),
    getIntBytes(senderKeyId),
    getIntBytes(receiverKeyId),
    getIntBytes(specVersion),
    getIntBytes(contentType),
  ]);
}

function aesGcmEncrypt(data: Buffer, gcmKey: Buffer, nonce: Buffer, aad: Buffer): Buffer {
  const cipher = createCipheriv("aes-256-gcm", gcmKey, nonce);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([encrypted, cipher.getAuthTag()]);
}

/** サーバー実装同様、autoPadding=true→false の順にフォールバックして復号を試みる */
function aesGcmDecrypt(message: Buffer, gcmKey: Buffer, nonce: Buffer, aad: Buffer): Buffer {
  const ciphertext = message.subarray(0, -16);
  const tag = message.subarray(-16);
  const attempt = (autoPadding: boolean) => {
    const decipher = createDecipheriv("aes-256-gcm", gcmKey, nonce);
    decipher.setAuthTag(tag);
    decipher.setAAD(aad);
    decipher.setAutoPadding(autoPadding);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  };
  try {
    return attempt(true);
  } catch {
    return attempt(false);
  }
}

// ─── 自己鍵の解決 ────────────────────────────────────────────────

export function invalidateSelfKeyCache(client: AnyClient, keyId?: number): void {
  const mem = selfKeyMemByClient.get(asBase(client));
  if (!mem) return;
  if (keyId === undefined) mem.clear();
  else mem.delete(keyId);
}

export async function getSelfKeyByKeyId(
  client: AnyClient,
  keyId: number,
): Promise<SelfKeyData | null> {
  const base = asBase(client);
  let mem = selfKeyMemByClient.get(base);
  if (!mem) {
    mem = new Map();
    selfKeyMemByClient.set(base, mem);
  }
  const hit = mem.get(keyId);
  if (hit) return hit;

  const raw = await base.storage.get(`e2eeKeys:${keyId}`);
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as SelfKeyData;
    if (parsed?.privKey) {
      const data = { keyId, privKey: parsed.privKey, pubKey: parsed.pubKey };
      mem.set(keyId, data);
      return data;
    }
  } catch {
    /* ignore corrupt cache */
  }
  return null;
}

export async function getSelfKeyByMid(client: AnyClient, mid: string): Promise<SelfKeyData | null> {
  if (!mid) return null;
  const raw = await asBase(client).storage.get(`e2eeKeys:${mid}`);
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as SelfKeyData;
    if (parsed?.privKey) return parsed;
  } catch {
    /* ignore corrupt cache */
  }
  return null;
}

async function listLocalSelfKeyMaterials(client: AnyClient): Promise<SelfKeyData[]> {
  const base = asBase(client);
  const mid = base.profile?.mid ?? "";
  const ids = new Set<number>();
  if (mid) {
    const midKey = await getSelfKeyByMid(client, mid);
    if (midKey) ids.add(midKey.keyId);
  }
  try {
    for (const sk of await base.talk.getE2EEPublicKeys()) {
      const id = publicKeyEntryKeyId(sk);
      if (id != null) ids.add(id);
    }
  } catch {
    /* ignore */
  }
  const out: SelfKeyData[] = [];
  for (const id of ids) {
    const k = await getSelfKeyByKeyId(client, id);
    if (k?.privKey) out.push(k);
  }
  return out;
}

async function resolvePeerPubKeyForUser(
  client: AnyClient,
  mid: string,
  keyId: number,
  opts: { skipCache?: boolean } = {},
): Promise<Buffer> {
  const base = asBase(client);
  const scopedKey = peerPubCacheKey(mid, keyId);
  const memKey = `${mid}:${keyId}`;

  // E2EE 非対応相手（公式アカウント等）は短時間スキップ。履歴 fetch のたびに negotiate を繰り返さない
  const missAt = noE2eePeerCache.get(mid);
  if (missAt != null && Date.now() - missAt < NO_E2EE_PEER_TTL_MS) {
    throw new Error(`Not support E2EE: ${mid}`);
  }

  if (!opts.skipCache) {
    let peerMem = peerPubMemByClient.get(base);
    if (!peerMem) {
      peerMem = new Map();
      peerPubMemByClient.set(base, peerMem);
    }
    const hit = peerMem.get(memKey);
    if (hit) return hit;

    const cached = await base.storage.get(scopedKey);
    if (cached && typeof cached === "string" && cached.length > 0) {
      const buf = Buffer.from(cached, "base64");
      peerMem.set(memKey, buf);
      return buf;
    }
    // L3: 旧形式 e2eePublicKeys:{keyId} の読み取りは廃止した（ユーザーで
    // スコープされておらず、別ユーザーの同 keyId 鍵を誤って使う余地があった）。
    // スコープ付きキャッシュに無ければ下の by-id RPC / negotiate で取り直す。
    // 旧キャッシュしか無かった場合は RPC が1回増えるだけで復号は壊れない。
    // 旧エントリ自体は公開鍵のみで無害のため、storage に列挙 API が無く
    // 削除できないこともあり残置する（新規書き込みはしない）。
  }

  // 履歴復号: negotiate は最新鍵のみ返すので、まず by-id で取る
  try {
    const pk = await base.talk.getE2EEPublicKey({
      mid,
      keyVersion: 1,
      keyId,
    });
    const keyData =
      (pk as { keyData?: Uint8Array | Buffer | string })?.keyData ??
      (pk as { 4?: Uint8Array | Buffer | string })?.[4];
    if (keyData) {
      const buf =
        publicKeyEntryKeyData({ keyData }) ??
        (typeof keyData === "string"
          ? Buffer.from(keyData, "base64")
          : Buffer.from(keyData as Uint8Array));
      const b64 = buf.toString("base64");
      await base.storage.set(scopedKey, b64);
      rememberPeerPub(base, mid, keyId, buf);
      return buf;
    }
  } catch {
    /* fall through to negotiate */
  }

  const negotiated = await base.talk.negotiateE2EEPublicKey({ mid });
  if (Number(negotiated.specVersion) === -1) {
    noE2eePeerCache.set(mid, Date.now());
    throw new Error(`Not support E2EE: ${mid}`);
  }
  const publicKey = negotiated.publicKey as unknown as { keyId: number; keyData: Uint8Array };
  if (Number(publicKey.keyId) !== keyId) {
    throw new Error(
      `E2EE key id ${keyId} not found on ${mid} (server latest is ${publicKey.keyId})`,
    );
  }
  const buf = Buffer.from(publicKey.keyData);
  await base.storage.set(scopedKey, buf.toString("base64"));
  rememberPeerPub(base, mid, keyId, buf);
  return buf;
}

function normalizeChunk(c: string | Uint8Array | Buffer): Buffer {
  if (Buffer.isBuffer(c)) return c;
  if (c instanceof Uint8Array) return Buffer.from(c);
  // thrift binary は JS では binary-string (latin1) として来ることもある
  const asLatin1 = Buffer.from(c, "latin1");
  const asUtf8 = Buffer.from(c, "utf-8");
  return asLatin1.length === asUtf8.length && asLatin1.equals(asUtf8) ? asUtf8 : asLatin1;
}

function tryGcmDecryptJson(
  message: Buffer,
  gcmKey: Buffer,
  nonce: Buffer,
  aad: Buffer,
): Record<string, unknown> | null {
  try {
    const plain = aesGcmDecrypt(message, gcmKey, nonce, aad);
    return JSON.parse(plain.toString("utf-8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

// ─── 送信: chunks を組み立てる ───────────────────────────────────

export interface LetterSealingEnvelope {
  chunks: Buffer[];
  contentMetadata: Record<string, string>;
}

/**
 * text / location / 任意 JSON ペイロードを Letter Sealing (specVersion=2, AES-256-GCM)
 * で暗号化し、そのまま client.base.talk.sendMessage() に渡せる chunks を返す。
 *
 * DM 宛は毎回サーバーへ negotiateE2EEPublicKey する (相手の最新公開鍵を得るため、
 * これは公式クライアントも毎回行う正規の手順)。ただし取得した鍵は TOFU ピンと
 * 照合し、ピンと違う鍵では送信を止めて PeerKeyChangedError を投げる
 * (e2ee/peerKeyPins.ts)。グループ/ルーム宛は Vyline 自前の
 * by-id 共有鍵キャッシュ (login/groupE2EE.ts) から解決する。
 *
 * DM では相手向けタプルに加えて、送信者の自分の他端末向けコピーを 5 要素タプルとして
 * chunks へ連結する (receiverKeyId = 自分の他登録 keyId, shared = sender_priv x
 * その端末の公開鍵)。これを付けないと送信者の他端末 (例: iPhone の公式アプリ) は
 * 復号できるタプルを持たず「このメッセージは、利用していた端末から移行されなかった
 * ため表示できません」と表示される。
 */
export async function encryptLetterSealingMessage(
  client: AnyClient,
  params: {
    to: string;
    from: string;
    contentType: number;
    payload: Record<string, unknown>;
  },
): Promise<LetterSealingEnvelope> {
  const { to, from, contentType, payload } = params;

  const selfKey = await getSelfKeyByMid(client, from);
  if (!selfKey) {
    throw new Error(`NoE2EEKey: local self key not found for ${from}`);
  }
  const senderKeyId = selfKey.keyId;
  const privKey = Buffer.from(selfKey.privKey, "base64");

  const isGroupLike = to.startsWith("c") || to.startsWith("r");
  let receiverKeyId: number;
  let sharedSecret: Buffer;
  let specVersion = 2;

  if (isGroupLike) {
    // 送信は常にサーバ最新の groupKeyId を使う（古いキャッシュだと E2EE_RECREATE_GROUP_KEY）
    const last = await asBase(client).talk.getLastE2EEGroupSharedKey({
      keyVersion: 2,
      chatMid: to,
    });
    const group = await ensureGroupKeyById(client, to, Number(last.groupKeyId));
    receiverKeyId = group.keyId;
    const groupPrivKey = Buffer.from(group.privKey, "base64");
    const selfPub = Buffer.from(selfKey.pubKey, "base64");
    // 公式実装同様、グループ共有鍵(スカラー) x 自分の公開鍵 で ECDH する
    sharedSecret = generateSharedSecret(groupPrivKey, selfPub);
  } else {
    const negotiated = await asBase(client).talk.negotiateE2EEPublicKey({ mid: to });
    specVersion = Number(negotiated.specVersion);
    if (specVersion === -1) {
      throw new Error(`Not support E2EE: ${to}`);
    }
    const publicKey = negotiated.publicKey as unknown as { keyId: number; keyData: Uint8Array };
    receiverKeyId = Number(publicKey.keyId);
    const peerPubKey = Buffer.from(publicKey.keyData);
    // 不正な鍵なら送信を止める。ピン留めより先に確かめ、不正な鍵をピンに残さない。
    // 相手の鍵が空か、自分の鍵が壊れているときは、不正な相手鍵とは扱わず今までの流れに任せる。
    const canCheck = peerPubKey.length > 0 && privKey.length === 32;
    if (canCheck && !trySharedSecret(privKey, peerPubKey)) {
      throw new InvalidPeerKeyError(to, receiverKeyId);
    }
    // TOFU ピンニング: ピンと違う鍵なら送信を止める (PeerKeyChangedError)。
    // 初回はこの鍵をピン留めする。
    await verifyPeerKeyForSend(client, to, receiverKeyId, peerPubKey);
    sharedSecret = generateSharedSecret(privKey, peerPubKey);
  }

  const salt = randomBytes(16);
  const gcmKey = sha256Concat(sharedSecret, salt, "Key");
  const aad = generateAAD(to, from, senderKeyId, receiverKeyId, specVersion, contentType);
  const nonce = randomBytes(12);
  const payloadBuf = Buffer.from(JSON.stringify(payload));
  const encData = aesGcmEncrypt(payloadBuf, gcmKey, nonce, aad);

  const chunks = [salt, encData, nonce, getIntBytes(senderKeyId), getIntBytes(receiverKeyId)];

  if (!isGroupLike) {
    // 送信者の他端末向けコピー: 自分の登録済み公開鍵それぞれへ同じペイロードを暗号化する
    // (グループは共有鍵に鍵IDが紐づくため対象外 — 自端末側は group priv + sender pub で復号済み)
    try {
      const ownKeys = (await asBase(client).talk.getE2EEPublicKeys()) ?? [];
      for (const k of ownKeys) {
        const kid = publicKeyEntryKeyId(k);
        const devicePub = publicKeyEntryKeyData(k);
        if (kid == null || kid === senderKeyId || !devicePub) continue;
        const selfSecret = trySharedSecret(privKey, devicePub);
        if (!selfSecret) continue;
        const selfSalt = randomBytes(16);
        const selfGcmKey = sha256Concat(selfSecret, selfSalt, "Key");
        const selfNonce = randomBytes(12);
        const selfAad = generateAAD(to, from, senderKeyId, kid, specVersion, contentType);
        const selfEnc = aesGcmEncrypt(payloadBuf, selfGcmKey, selfNonce, selfAad);
        chunks.push(selfSalt, selfEnc, selfNonce, getIntBytes(senderKeyId), getIntBytes(kid));
      }
    } catch (err) {
      // 他端末向けコピーの失敗は送信自体を止めない（後方互換）
      asBase(client).log("vyline:e2ee", { phase: "self-copy-skip", to, error: String(err) });
    }
  }

  return {
    chunks,
    contentMetadata: {
      e2eeVersion: "2",
      contentType: String(contentType),
      e2eeMark: "2",
    },
  };
}

export function encryptLetterSealingText(
  client: AnyClient,
  to: string,
  from: string,
  text: string,
): Promise<LetterSealingEnvelope> {
  return encryptLetterSealingMessage(client, {
    to,
    from,
    contentType: LETTER_SEALING_CONTENT_TYPE.TEXT,
    payload: { text },
  });
}

// ─── 受信: chunks を復号する ─────────────────────────────────────

export interface LetterSealingDecryptResult {
  json: Record<string, unknown>;
}

/**
 * chunks (salt, encData+tag, nonce, senderKeyId, receiverKeyId) を復号する。
 * グループ鍵は Vyline の by-id キャッシュ (login/groupE2EE.ts) を直接参照する
 * (プロトコルスタック標準の単一キャッシュには依存しない)。
 *
 * DM では:
 * - AAD の to/from 候補を複数試す (msg.to 欠落・chatMid 取り違え対策)
 * - 自己鍵は envelope の keyId 優先。無ければローカル全鍵で総当り
 * - 相手公開鍵キャッシュが汚染されている場合は skipCache で再取得
 */
export async function decryptLetterSealingMessage(
  client: AnyClient,
  params: {
    to: string;
    from: string;
    isSelf: boolean;
    chunks: Array<string | Uint8Array>;
    specVersion?: number;
    contentType?: number;
    /** DM の AAD 取り違え対策用の追加 to 候補 (chatMid / myMid など) */
    altTo?: string[];
  },
): Promise<LetterSealingDecryptResult> {
  const base = asBase(client);
  const { from, isSelf } = params;
  const normalized = params.chunks.map((c) => normalizeChunk(c));
  // chunks は 5 要素タプル (salt, encData, nonce, senderKeyId, receiverKeyId) の連結。
  // DM は相手向け + 送信者の他端末向けコピーが複数連なることがある。
  const tuples: Buffer[][] = [];
  for (let i = 0; i + 5 <= normalized.length; i += 5) {
    tuples.push(normalized.slice(i, i + 5) as Buffer[]);
  }
  if (tuples.length === 0 || normalized.length % 5 !== 0) {
    throw new Error("invalid Letter Sealing chunks (expected 5-element tuples)");
  }
  const specVersion = params.specVersion ?? 2;
  const contentType = params.contentType ?? 0;
  const myMid = base.profile?.mid ?? "";
  const firstTuple = tuples[0] as [Buffer, Buffer, Buffer, Buffer, Buffer];
  const firstSenderKeyId = byte2int(firstTuple[3]);
  const firstReceiverKeyId = byte2int(firstTuple[4]);
  let localsCache: SelfKeyData[] | null = null;
  const getLocals = async () => {
    if (!localsCache) localsCache = await listLocalSelfKeyMaterials(client);
    return localsCache;
  };

  const toCandidates = [
    ...new Set(
      [params.to, ...(params.altTo ?? [])].filter((t) => typeof t === "string" && t.length > 0),
    ),
  ];

  for (const to of toCandidates) {
    const isGroupLike = to.startsWith("c") || to.startsWith("r");
    for (const tuple of tuples) {
      const [salt, message, nonce, senderKeyIdBuf, receiverKeyIdBuf] = tuple as [
        Buffer,
        Buffer,
        Buffer,
        Buffer,
        Buffer,
      ];
      const senderKeyId = byte2int(senderKeyIdBuf);
      const receiverKeyId = byte2int(receiverKeyIdBuf);
      try {
        if (isGroupLike) {
          const group = await loadGroupKey(client, to, receiverKeyId);
          if (!group) continue;
          const privKey = Buffer.from(group.privKey, "base64");
          let peerPubKey: Buffer;
          if (isSelf) {
            const selfKey =
              (await getSelfKeyByKeyId(client, senderKeyId)) ??
              (await getSelfKeyByMid(client, myMid));
            if (!selfKey) continue;
            peerPubKey = Buffer.from(selfKey.pubKey, "base64");
          } else {
            peerPubKey = await resolvePeerPubKeyForUser(client, from, senderKeyId);
          }
          const sharedSecret = generateSharedSecret(privKey, peerPubKey);
          const gcmKey = sha256Concat(sharedSecret, salt, "Key");
          const aad = generateAAD(to, from, senderKeyId, receiverKeyId, specVersion, contentType);
          const json = tryGcmDecryptJson(message, gcmKey, nonce, aad);
          if (json) {
            // 復号成功 = 送信者がこの公開鍵の秘密鍵を持つことの証明。
            // 認証済みの鍵だけをピンとして採用・更新する。
            await confirmPeerKeyAfterDecrypt(client, from, senderKeyId, peerPubKey);
            return { json };
          }
          continue;
        }

        // ── DM ──
        const interpretations = isSelf
          ? [
              // 送信端末自身: 相手向けタプルを送信秘密鍵 + 相手公開鍵で復号
              { selfKeyId: senderKeyId, peerMid: to, peerKeyId: receiverKeyId },
              // 自分の他端末向けコピー: この端末の秘密鍵 + 送信端末の自分公開鍵で復号
              ...(myMid
                ? [{ selfKeyId: receiverKeyId, peerMid: myMid, peerKeyId: senderKeyId }]
                : []),
            ]
          : [{ selfKeyId: receiverKeyId, peerMid: from, peerKeyId: senderKeyId }];

        for (const interp of interpretations) {
          const exact = await getSelfKeyByKeyId(client, interp.selfKeyId);
          const selfKeys: SelfKeyData[] = [];
          if (exact?.privKey) selfKeys.push(exact);
          for (const k of await getLocals()) {
            if (!selfKeys.some((s) => s.keyId === k.keyId)) selfKeys.push(k);
          }
          if (!selfKeys.length) continue;

          let peerPubKey: Buffer | null = null;
          if (interp.peerMid === myMid) {
            // 自分宛コピーのピア公開鍵は自分の鍵。ローカルの SelfKeyData を優先する
            const ownPeer = await getSelfKeyByKeyId(client, interp.peerKeyId);
            if (ownPeer?.pubKey) peerPubKey = Buffer.from(ownPeer.pubKey, "base64");
          }
          if (!peerPubKey) {
            for (const skipCache of [false, true]) {
              try {
                peerPubKey = await resolvePeerPubKeyForUser(
                  client,
                  interp.peerMid,
                  interp.peerKeyId,
                  {
                    skipCache,
                  },
                );
                break;
              } catch {
                /* try next */
              }
            }
          }
          if (!peerPubKey) continue;

          for (const selfKey of selfKeys) {
            const privKey = Buffer.from(selfKey.privKey, "base64");
            const sharedSecret = trySharedSecret(privKey, peerPubKey);
            if (!sharedSecret) continue;
            const gcmKey = sha256Concat(sharedSecret, salt, "Key");
            const aad = generateAAD(to, from, senderKeyId, receiverKeyId, specVersion, contentType);
            const json = tryGcmDecryptJson(message, gcmKey, nonce, aad);
            if (json) {
              // 復号成功 = ピアがこの公開鍵の秘密鍵を持つことの証明。
              // 認証済みの鍵だけをピンとして採用・更新する。
              await confirmPeerKeyAfterDecrypt(
                client,
                interp.peerMid,
                interp.peerKeyId,
                peerPubKey,
              );
              if (selfKey.keyId !== interp.selfKeyId) {
                base.log("vyline:e2ee", {
                  phase: "dm-decrypt-fallback-self-key",
                  expectedSelfKeyId: interp.selfKeyId,
                  usedSelfKeyId: selfKey.keyId,
                  to,
                  from,
                });
              }
              return { json };
            }
          }
        }
      } catch {
        /* try next tuple / to candidate */
      }
    }
  }

  throw new Error(
    `Unsupported state or unable to authenticate data (senderKeyId=${firstSenderKeyId}, receiverKeyId=${firstReceiverKeyId}, to=${params.to}, from=${from}, contentType=${contentType})`,
  );
}

function rememberPeerPub(base: BaseClient, mid: string, keyId: number, buf: Buffer): void {
  let peerMem = peerPubMemByClient.get(base);
  if (!peerMem) {
    peerMem = new Map();
    peerPubMemByClient.set(base, peerMem);
  }
  peerMem.set(`${mid}:${keyId}`, buf);
}

/** getE2EEPublicKeys の要素は named field か数値 field ("2"=keyId, "4"=keyData) で来る */
function publicKeyEntryKeyId(entry: unknown): number | null {
  const o = entry as { keyId?: number | string; "2"?: number | string } | null;
  const id = Number(o?.keyId ?? o?.[2]);
  return Number.isFinite(id) ? id : null;
}

function publicKeyEntryKeyData(entry: unknown): Buffer | null {
  const o = entry as { keyData?: string | Uint8Array; "4"?: string | Uint8Array } | null;
  const raw = o?.keyData ?? o?.[4];
  if (raw == null) return null;
  if (typeof raw !== "string") return Buffer.from(raw);
  // thrift STRING 型で届くバイナリは、有効な UTF-8 のとき文字列に変換済み。
  // サーバー実装によっては base64 文字列で返ることもあるため、
  // Curve25519 公開鍵の長さ (32B) になる方を選ぶ。どちらも合わなければ
  // 不正な鍵として null (その端末向けコピーは作らない)。
  const utf8 = Buffer.from(raw, "utf8");
  if (utf8.length === 32) return utf8;
  const b64 = Buffer.from(raw, "base64");
  return b64.length === 32 ? b64 : null;
}

function chunkToKeyId(chunk: unknown): number | null {
  if (chunk == null) return null;
  try {
    return byte2int(normalizeChunk(chunk as string | Uint8Array));
  } catch {
    return null;
  }
}

/**
 * Desktop 準拠: バッチ復号前に DM 相手公開鍵を並列プリフェッチ（メッセージ毎 RPC を避ける）
 */
export function invalidatePeerPubCache(client: AnyClient, mid: string, keyId: number): void {
  peerPubMemByClient.get(asBase(client))?.delete(`${mid}:${keyId}`);
}

export async function prefetchDmPeerKeysForMessages(
  client: AnyClient,
  myMid: string,
  messages: Array<{ from?: unknown; to?: unknown; chunks?: unknown[] }>,
): Promise<void> {
  if (!myMid) return;
  const needs = new Map<string, Set<number>>();
  const add = (mid: string, keyId: number) => {
    if (!mid.startsWith("u") || keyId <= 0) return;
    const set = needs.get(mid) ?? new Set<number>();
    set.add(keyId);
    needs.set(mid, set);
  };

  for (const msg of messages) {
    if (!Array.isArray(msg.chunks) || msg.chunks.length < 5) continue;
    const from = String(msg.from ?? "");
    const to = String(msg.to ?? "");
    for (let i = 0; i + 5 <= msg.chunks.length; i += 5) {
      const senderKeyId = chunkToKeyId(msg.chunks[i + 3]);
      const receiverKeyId = chunkToKeyId(msg.chunks[i + 4]);
      if (senderKeyId == null || receiverKeyId == null) continue;
      if (from === myMid) {
        if (to.startsWith("u")) add(to, receiverKeyId);
        // 自分の他端末向けコピーのピア公開鍵は自分の鍵 (送信端末の自分 pub)
        add(myMid, senderKeyId);
      } else if (from.startsWith("u")) {
        add(from, senderKeyId);
      }
    }
  }

  const tasks: Promise<unknown>[] = [];
  for (const [mid, keyIds] of needs) {
    for (const keyId of keyIds) {
      tasks.push(resolvePeerPubKeyForUser(client, mid, keyId).catch(() => undefined));
    }
  }
  if (tasks.length > 0) await Promise.all(tasks);
}
