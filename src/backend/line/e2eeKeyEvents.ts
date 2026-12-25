/**
 * line/e2eeKeyEvents.ts — #541 の E2EE 自己鍵イベントの中継。
 *
 * protocol (#541, `fix/e2ee-protocol-crypto`) が emit する
 * `e2ee:keyMismatch` / `e2ee:keyUnverified` は、自分の keychain 鍵を
 * サーバ登録公開鍵と照合した結果で、ペイロードは `{ keyId, reason }` のみ
 * （相手 mid・フィンガープリントは無い。対象は自分のアカウントの鍵）。
 *
 * backend は BaseClient にリスナーを付けて既存の Talk Push バッファ
 * (pushTalkEvent → SSE events/stream → fetchOperations) へ載せる。
 * 新規の配送基盤は作らない。
 *
 * 注意 — 取りこぼし: イベントはログイン時の keychain 取り込みで発火する
 * ため、ログイン完了後に付くリスナーでは拾えない場合がある。その分は
 * service/lineService/e2ee.ts の getSelfKeyStatusForAccount が保存鍵と
 * サーバ鍵を再照合して補い、フロントはアカウント有効化時に
 * GET /line/:accountId/e2ee/self-key で取得する。ここでは発火時点の
 * イベントをアカウント単位で最新 1 件だけ記録し、status 側へ渡す。
 */

import { childLogger } from "../logger.js";
import { pushTalkEvent } from "./talkEventBuffer.js";

const log = childLogger("e2eeKeyEvents");

export type E2EEKeyEventKind = "e2ee:keyMismatch" | "e2ee:keyUnverified";

/** #541 の emit ペイロード。keyId 必須、reason は説明文。 */
export type E2EEKeyEventPayload = {
  keyId: number | string;
  reason?: string;
};

/**
 * protocol の BaseClient は TypedEventEmitter で `e2ee:*` を型に持たない
 * ため（#541 も `as LooseType` で emit している）、リスナー側は最小の
 * 構造型で受ける。呼び出し側でキャストする。
 */
export type E2EEKeyEventEmitter = {
  on(event: E2EEKeyEventKind, listener: (payload: unknown) => void): unknown;
};

export type E2EEKeyEventRecord = {
  kind: E2EEKeyEventKind;
  keyId: number | string;
  reason: string;
  /** 受信時刻 (ms epoch)。表示の新しさ判定・重複抑止用。 */
  at: number;
};

type AccountRecords = {
  mismatch: E2EEKeyEventRecord | null;
  unverified: E2EEKeyEventRecord | null;
};

const records = new Map<string, AccountRecords>();

/** 同一 BaseClient への二重登録を防ぐ。watchAuthToken が複数経路から呼ばれても push が重複しない。 */
const attachedEmitters = new WeakSet<object>();

function normalizePayload(kind: E2EEKeyEventKind, payload: unknown): E2EEKeyEventPayload | null {
  if (!payload || typeof payload !== "object") return null;
  const keyId = (payload as { keyId?: unknown }).keyId;
  if (typeof keyId !== "number" && typeof keyId !== "string") return null;
  if (keyId === "") return null;
  const reason = (payload as { reason?: unknown }).reason;
  return {
    keyId,
    ...(typeof reason === "string" && reason.length > 0 ? { reason } : {}),
  };
}

/**
 * 1 件の自己鍵イベントを記録し、Talk Push バッファへ載せる。
 * ペイロードが不正な場合は無視して null を返す（鍵素材はここを通らない）。
 */
export function recordE2EEKeyEvent(
  accountId: string,
  kind: E2EEKeyEventKind,
  payload: unknown,
): E2EEKeyEventRecord | null {
  const normalized = normalizePayload(kind, payload);
  if (!normalized) {
    log.warn({ accountId, kind }, "e2ee key event ignored (invalid payload)");
    return null;
  }
  const record: E2EEKeyEventRecord = {
    kind,
    keyId: normalized.keyId,
    reason: normalized.reason ?? "",
    at: Date.now(),
  };
  const current = records.get(accountId) ?? { mismatch: null, unverified: null };
  if (kind === "e2ee:keyMismatch") {
    current.mismatch = record;
    // 不一致が確定した鍵は「未確認」ではなくなったので、同じ keyId の未確認記録を落とす。
    if (current.unverified?.keyId === record.keyId) current.unverified = null;
  } else {
    current.unverified = record;
  }
  records.set(accountId, current);
  pushTalkEvent(accountId, {
    kind,
    keyId: normalized.keyId,
    ...(normalized.reason !== undefined ? { reason: normalized.reason } : {}),
  });
  if (kind === "e2ee:keyMismatch") {
    log.warn({ accountId, keyId: normalized.keyId }, "e2ee self key mismatch (not saved)");
  } else {
    log.info({ accountId, keyId: normalized.keyId }, "e2ee self key unverified (saved)");
  }
  return record;
}

/**
 * BaseClient に 2 つの自己鍵イベントのリスナーを付ける。
 * 同一 emitter への 2 回目以降は何もしない。
 */
export function attachE2EEKeyEventListeners(emitter: E2EEKeyEventEmitter, accountId: string): void {
  if (attachedEmitters.has(emitter as object)) return;
  attachedEmitters.add(emitter as object);
  emitter.on("e2ee:keyMismatch", (payload) => {
    recordE2EEKeyEvent(accountId, "e2ee:keyMismatch", payload);
  });
  emitter.on("e2ee:keyUnverified", (payload) => {
    recordE2EEKeyEvent(accountId, "e2ee:keyUnverified", payload);
  });
}

/** アカウントの最新記録。status エンドポイントが再照合結果と突き合わせる。 */
export function getE2EEKeyEvents(accountId: string): AccountRecords {
  const current = records.get(accountId);
  return {
    mismatch: current?.mismatch ?? null,
    unverified: current?.unverified ?? null,
  };
}

/** ログアウト時などに記録を破棄する。Talk Push バッファ自体は触らない。 */
export function clearE2EEKeyEvents(accountId: string): void {
  records.delete(accountId);
}
