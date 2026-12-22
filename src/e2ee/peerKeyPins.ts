/**
 * e2ee/peerKeyPins.ts — 相手公開鍵の TOFU ピンニング＋鍵変更検出
 *
 * H2 対応。LINE サーバが返す相手公開鍵を無条件に信じる現状では、サーバ侵害・
 * 応答改変による公開鍵すり替え (MITM) を検出する手段がない。ここでは相手 mid
 * ごとに最初に見た公開鍵をピン留めし、以降は以下を保証する:
 *
 * - 送信: negotiate した鍵がピンと違えば送信を止め、PeerKeyChangedError を投げる。
 *   平文フォールバックや別経路での送信は呼び出し側で抑止する (send.ts 参照)。
 *   ユーザーが新しい鍵を確認すれば acceptPeerKeyChange() でピンを更新できる。
 * - 受信: 復号に成功した鍵だけをピンとして採用する。GCM タグの検証に成功した
 *   ことは、送信者がその公開鍵に対応する秘密鍵を持つことの証明になるため、
 *   復号成功を条件にピンを更新してよい。変更は記録し、UI へ出す。
 *
 * ピンはアカウント別の protocol storage (`e2eePeerPins:{mid}`) に保存する。
 * フィンガープリントは公開鍵の SHA-256 (hex)。秘密鍵・公開鍵の実値は
 * ログ・エラー・UI には出さず、フィンガープリントと keyId のみを扱う。
 */

import { createHash } from "node:crypto";
import type { Client } from "@vyline/protocol/stack";
import type { BaseClient } from "@vyline/protocol/stack/base";

type AnyClient = Client | BaseClient;

function asBase(client: AnyClient): BaseClient {
  return "base" in client ? (client as Client).base : (client as BaseClient);
}

/** Desktop は起動時に鍵をメモリ常駐 — 復号のたびに storage を読まないためのピンキャッシュ */
const peerPinMemByClient = new WeakMap<BaseClient, Map<string, PeerKeyPin | null>>();

function peerPinMem(base: BaseClient): Map<string, PeerKeyPin | null> {
  let mem = peerPinMemByClient.get(base);
  if (!mem) {
    mem = new Map();
    peerPinMemByClient.set(base, mem);
  }
  return mem;
}

/** ピン留めされた相手公開鍵 (mid ごとに1件)。 */
export interface PeerKeyPin {
  mid: string;
  keyId: number;
  /** base64 の公開鍵 (32B)。ピンの比較に使う。 */
  pubKeyB64: string;
  /** 公開鍵の SHA-256 hex (64文字)。セーフティナンバー相当。 */
  fingerprint: string;
  firstSeenAt: number;
  updatedAt: number;
}

/** 検出した鍵変更の記録 (最新1件)。UI への表示と確認フローに使う。 */
export interface PeerKeyChange {
  mid: string;
  oldKeyId: number;
  oldFingerprint: string;
  newKeyId: number;
  newFingerprint: string;
  detectedAt: number;
  /** ユーザーが変更を確認済みか。未確認の間は UI で警告を出し続ける。 */
  acknowledged: boolean;
}

export function peerPinStorageKey(mid: string): string {
  return `e2eePeerPins:${mid}`;
}

export function peerKeyChangeStorageKey(mid: string): string {
  return `e2eeKeyChanges:${mid}`;
}

/** 公開鍵のフィンガープリント (SHA-256 hex)。セーフティナンバー相当。 */
export function computePeerKeyFingerprint(pubKey: Buffer): string {
  return createHash("sha256").update(pubKey).digest("hex");
}

/** フィンガープリントを 4 文字ずつ空白区切りにして表示用に整形する。 */
export function formatKeyFingerprint(fingerprint: string): string {
  const hex = fingerprint.replace(/[^0-9a-f]/gi, "").toLowerCase();
  return hex.replace(/(.{4})(?=.)/g, "$1 ").trim();
}

/** フィンガープリントの短縮表示 (先頭 16 文字 = 4 グループ)。一覧・バナー用。 */
export function shortKeyFingerprint(fingerprint: string): string {
  return formatKeyFingerprint(fingerprint.slice(0, 16));
}

export async function getPeerKeyPin(client: AnyClient, mid: string): Promise<PeerKeyPin | null> {
  if (!mid) return null;
  const base = asBase(client);
  const mem = peerPinMem(base);
  if (mem.has(mid)) return mem.get(mid) ?? null;
  const raw = await base.storage.get(peerPinStorageKey(mid));
  if (!raw || typeof raw !== "string") {
    mem.set(mid, null);
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as PeerKeyPin;
    if (
      parsed?.mid === mid &&
      Number.isFinite(parsed.keyId) &&
      typeof parsed.pubKeyB64 === "string" &&
      typeof parsed.fingerprint === "string"
    ) {
      mem.set(mid, parsed);
      return parsed;
    }
  } catch {
    /* ignore corrupt pin */
  }
  mem.set(mid, null);
  return null;
}

async function setPeerKeyPin(client: AnyClient, pin: PeerKeyPin): Promise<void> {
  const base = asBase(client);
  peerPinMem(base).set(pin.mid, pin);
  await base.storage.set(peerPinStorageKey(pin.mid), JSON.stringify(pin));
}

/** ピンのメモリキャッシュを捨てる (テスト・ピン削除時の整合性用)。 */
export function invalidatePeerKeyPin(client: AnyClient, mid: string): void {
  peerPinMem(asBase(client)).delete(mid);
}

export async function getPeerKeyChange(
  client: AnyClient,
  mid: string,
): Promise<PeerKeyChange | null> {
  if (!mid) return null;
  const raw = await asBase(client).storage.get(peerKeyChangeStorageKey(mid));
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as PeerKeyChange;
    if (
      parsed?.mid === mid &&
      Number.isFinite(parsed.oldKeyId) &&
      Number.isFinite(parsed.newKeyId) &&
      typeof parsed.oldFingerprint === "string" &&
      typeof parsed.newFingerprint === "string"
    ) {
      return parsed;
    }
  } catch {
    /* ignore corrupt record */
  }
  return null;
}

async function recordPeerKeyChange(client: AnyClient, change: PeerKeyChange): Promise<void> {
  await asBase(client).storage.set(peerKeyChangeStorageKey(change.mid), JSON.stringify(change));
}

/** 記録済みの鍵変更を「確認済み」にする (ピンは触らない)。 */
export async function acknowledgePeerKeyChange(client: AnyClient, mid: string): Promise<void> {
  const change = await getPeerKeyChange(client, mid);
  if (!change) return;
  if (change.acknowledged) return;
  await recordPeerKeyChange(client, { ...change, acknowledged: true });
}

export type PeerKeyPinStatus = "new" | "match" | "changed";

export interface PeerKeyCheck {
  status: PeerKeyPinStatus;
  pin: PeerKeyPin | null;
  fingerprint: string;
}

/**
 * 取得した相手公開鍵をピンと照合する。ピンはここでは更新しない
 * (更新は送信時の verifyPeerKeyForSend / 受信復号成功時の confirmPeerKeyAfterDecrypt が行う)。
 */
export async function checkPeerKeyAgainstPin(
  client: AnyClient,
  mid: string,
  keyId: number,
  pubKey: Buffer,
): Promise<PeerKeyCheck> {
  const fingerprint = computePeerKeyFingerprint(pubKey);
  const pin = await getPeerKeyPin(client, mid);
  if (!pin) return { status: "new", pin: null, fingerprint };
  if (pin.keyId === keyId && pin.pubKeyB64 === pubKey.toString("base64")) {
    return { status: "match", pin, fingerprint };
  }
  return { status: "changed", pin, fingerprint };
}

/** 相手公開鍵の変更を検出したときに投げる。送信を止めるための合図。 */
export class PeerKeyChangedError extends Error {
  readonly code = "E2EE_PEER_KEY_CHANGED";
  readonly mid: string;
  readonly oldKeyId: number;
  readonly newKeyId: number;
  readonly oldFingerprint: string;
  readonly newFingerprint: string;

  constructor(change: Omit<PeerKeyChange, "detectedAt" | "acknowledged">) {
    super(
      `E2EE_PEER_KEY_CHANGED: peer key changed for ${change.mid} ` +
        `(keyId ${change.oldKeyId} -> ${change.newKeyId})`,
    );
    this.name = "PeerKeyChangedError";
    this.mid = change.mid;
    this.oldKeyId = change.oldKeyId;
    this.newKeyId = change.newKeyId;
    this.oldFingerprint = change.oldFingerprint;
    this.newFingerprint = change.newFingerprint;
  }

  toChange(): PeerKeyChange {
    return {
      mid: this.mid,
      oldKeyId: this.oldKeyId,
      oldFingerprint: this.oldFingerprint,
      newKeyId: this.newKeyId,
      newFingerprint: this.newFingerprint,
      detectedAt: Date.now(),
      acknowledged: false,
    };
  }
}

export function isPeerKeyChangedError(error: unknown): error is PeerKeyChangedError {
  if (error instanceof PeerKeyChangedError) return true;
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "E2EE_PEER_KEY_CHANGED") return true;
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("E2EE_PEER_KEY_CHANGED");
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

/**
 * 送信時: negotiate した相手公開鍵をピンと照合する。
 * - ピン無し (初回): その鍵をピン留めして通す (TOFU)。
 * - 一致: 通す。
 * - 不一致: 変更を記録し、PeerKeyChangedError を投げて送信を止める。
 *   平文フォールバックへは絶対に落とさないこと (呼び出し側で再 throw する)。
 */
export async function verifyPeerKeyForSend(
  client: AnyClient,
  mid: string,
  keyId: number,
  pubKey: Buffer,
): Promise<PeerKeyPin> {
  const base = asBase(client);
  const { status, pin, fingerprint } = await checkPeerKeyAgainstPin(client, mid, keyId, pubKey);
  if (status === "match" && pin) return pin;
  const now = Date.now();
  if (status === "new") {
    const next: PeerKeyPin = {
      mid,
      keyId,
      pubKeyB64: pubKey.toString("base64"),
      fingerprint,
      firstSeenAt: now,
      updatedAt: now,
    };
    await setPeerKeyPin(client, next);
    base.log("vyline:e2ee", {
      phase: "peer-key-pin-first-seen",
      mid,
      keyId,
      fingerprint,
    });
    return next;
  }
  // status === "changed": ピンは更新せず、変更を記録して送信を止める
  const err = new PeerKeyChangedError({
    mid,
    oldKeyId: pin?.keyId ?? -1,
    oldFingerprint: pin?.fingerprint ?? "",
    newKeyId: keyId,
    newFingerprint: fingerprint,
  });
  await recordPeerKeyChange(client, err.toChange());
  base.log("vyline:e2ee", {
    phase: "peer-key-changed-send-blocked",
    mid,
    oldKeyId: err.oldKeyId,
    newKeyId: err.newKeyId,
    oldFingerprint: err.oldFingerprint,
    newFingerprint: err.newFingerprint,
  });
  throw err;
}

/**
 * 受信時: 復号に成功した相手公開鍵だけをピンとして採用する。
 * GCM タグの検証成功は、送信者がその公開鍵に対応する秘密鍵を持つことの
 * 証明になるため、復号成功を条件にピンを更新してよい。
 * - ピン無し (初回): その鍵をピン留めする (TOFU)。
 * - 一致: 何もしない。
 * - 不一致: ピンを新鍵へ更新し、変更を記録して warn ログを出す。
 *   自分自身の鍵 (他端末向けコピー) はピン留めの対象外。
 */
export async function confirmPeerKeyAfterDecrypt(
  client: AnyClient,
  mid: string,
  keyId: number,
  pubKey: Buffer,
): Promise<void> {
  const base = asBase(client);
  const myMid = base.profile?.mid ?? "";
  if (!mid || mid === myMid) return;
  const { status, pin, fingerprint } = await checkPeerKeyAgainstPin(client, mid, keyId, pubKey);
  const now = Date.now();
  if (status === "match") return;
  if (status === "new") {
    await setPeerKeyPin(client, {
      mid,
      keyId,
      pubKeyB64: pubKey.toString("base64"),
      fingerprint,
      firstSeenAt: now,
      updatedAt: now,
    });
    base.log("vyline:e2ee", {
      phase: "peer-key-pin-first-seen",
      mid,
      keyId,
      fingerprint,
    });
    return;
  }
  // status === "changed": 復号成功で認証済みの新鍵へピンを更新し、変更を記録する
  await setPeerKeyPin(client, {
    mid,
    keyId,
    pubKeyB64: pubKey.toString("base64"),
    fingerprint,
    firstSeenAt: pin?.firstSeenAt ?? now,
    updatedAt: now,
  });
  await recordPeerKeyChange(client, {
    mid,
    oldKeyId: pin?.keyId ?? -1,
    oldFingerprint: pin?.fingerprint ?? "",
    newKeyId: keyId,
    newFingerprint: fingerprint,
    detectedAt: now,
    acknowledged: false,
  });
  base.log("vyline:e2ee", {
    phase: "peer-key-changed-on-receive",
    mid,
    oldKeyId: pin?.keyId ?? -1,
    newKeyId: keyId,
    oldFingerprint: pin?.fingerprint ?? "",
    newFingerprint: fingerprint,
  });
}

/**
 * ユーザー確認後の新鍵受け入れ。サーバから改めて negotiate し直し、
 * そのフィンガープリントがユーザーの確認したものと一致する場合のみ
 * ピンを更新する (確認後にサーバの鍵がさらに変わっていたら受け入れない)。
 * expectedNewFingerprint を省略した場合はピンを触らず、記録済みの
 * 鍵変更を確認済みにするだけ (受信側で既にピンが更新済みのケース用)。
 */
export async function acceptPeerKeyChange(
  client: AnyClient,
  mid: string,
  expectedNewFingerprint?: string,
): Promise<{ pin: PeerKeyPin | null; change: PeerKeyChange | null }> {
  const base = asBase(client);
  if (expectedNewFingerprint) {
    const negotiated = await base.talk.negotiateE2EEPublicKey({ mid });
    if (Number(negotiated.specVersion) === -1) {
      throw new Error(`Not support E2EE: ${mid}`);
    }
    const publicKey = negotiated.publicKey as unknown as { keyId: number; keyData: Uint8Array };
    const pubKey = Buffer.from(publicKey.keyData);
    const fingerprint = computePeerKeyFingerprint(pubKey);
    if (fingerprint !== expectedNewFingerprint.toLowerCase().replace(/[^0-9a-f]/g, "")) {
      throw new Error(
        `E2EE_PEER_KEY_CHANGED: server key no longer matches the confirmed fingerprint (mid=${mid}, keyId=${Number(publicKey.keyId)})`,
      );
    }
    const prev = await getPeerKeyPin(client, mid);
    const now = Date.now();
    const pin: PeerKeyPin = {
      mid,
      keyId: Number(publicKey.keyId),
      pubKeyB64: pubKey.toString("base64"),
      fingerprint,
      firstSeenAt: prev?.firstSeenAt ?? now,
      updatedAt: now,
    };
    await setPeerKeyPin(client, pin);
    await acknowledgePeerKeyChange(client, mid);
    base.log("vyline:e2ee", {
      phase: "peer-key-change-accepted",
      mid,
      keyId: pin.keyId,
      fingerprint,
    });
    return { pin, change: await getPeerKeyChange(client, mid) };
  }
  await acknowledgePeerKeyChange(client, mid);
  return { pin: await getPeerKeyPin(client, mid), change: await getPeerKeyChange(client, mid) };
}
