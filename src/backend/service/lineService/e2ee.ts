/**
 * lineService/e2ee.ts — E2EE。
 * グループ鍵の確保・再作成、Letter Sealing / protocol 復号、送信時の鍵エラー判定。
 */

import type { getClient } from "../../line/clientManager.js";
import { peerPubCacheKey, selfPubCacheKey } from "@vyline-dev/protocol/e2ee/pubCacheKeys";
import {
  ensureValidE2EEIdentity,
  ensureGroupKeyById,
  groupKeyIdFromMessage,
  recreateE2EEGroupKey,
  decryptLetterSealingMessage,
  invalidatePeerPubCache,
  invalidateSelfKeyCache,
  acceptPeerKeyChange,
  getPeerKeyChange,
  getPeerKeyPin,
  isPeerKeyChangedError,
  LETTER_SEALING_CONTENT_TYPE,
} from "@vyline-dev/protocol";
import type { PeerKeyChange, PeerKeyPin } from "@vyline-dev/protocol";
import { log, requireClient } from "./runtime.js";
import { clearDecryptedMessageCache } from "./decryptCache.js";
import { InflightCache, KeyedSet, TtlCache } from "./cache.js";
import {
  MAX_PREVIEW_DECRYPT_FAILURES,
  PREVIEW_DECRYPT_RETRY_DELAY_MS,
} from "../previewDecryptBackoff.js";

// ─── E2EE: グループ鍵（Desktop/Android 準拠 by-id）──────────

export const groupKeyWarm = new KeyedSet();

/** 一覧のプレビュー復号を走らせているアカウント（定期の再取得で重ねない） */
export const previewEnrichInflight = new KeyedSet();

/** プレビュー復号失敗は短時間だけ抑止し、記録数も上限を設ける */
export const previewDecryptFailed = new TtlCache<true>({
  ttlMs: PREVIEW_DECRYPT_RETRY_DELAY_MS,
  maxSize: MAX_PREVIEW_DECRYPT_FAILURES,
});

/** warm 失敗済み（秘密鍵欠落など）。毎回 API 連打しない */
export const groupKeyWarmFailed = new KeyedSet();

/** warm 進行中。同時呼び出しの重複を防ぐ */
const groupKeyWarmInflight = new InflightCache<void>();

/** DM 公開鍵キャッシュ掃除を短時間に繰り返さない（相手鍵ローテーション後の再クリアを許可） */
const DM_PUBKEY_CLEAR_COOLDOWN_MS = 60_000;
export const dmPubKeyCleared = new TtlCache<true>({
  ttlMs: DM_PUBKEY_CLEAR_COOLDOWN_MS,
  maxSize: 512,
});

/**
 * フルリトライ（鍵キャッシュ掃除＋再取得＋再復号）まで失敗した鍵ペア。
 * セッション内に秘密鍵が無いメッセージ（セカンダリ端末で他端末の鍵宛に
 * 暗号化された履歴など）はリトライしても復号できず、バッチ全件で繰り返すと
 * 鍵再取得 RPC が Talk の background キューと回線を占有し、送信など無関係な
 * 処理までタイムアウトさせる。初回の復号試行は常に行うため、鍵が後から
 * 取り込まれれば TTL 経過を待たずに復号できる。
 */
const DECRYPT_RETRY_POISON_TTL_MS = 10 * 60_000;
export const decryptRetryPoisoned = new TtlCache<true>({
  ttlMs: DECRYPT_RETRY_POISON_TTL_MS,
  maxSize: 512,
});

function decryptRetryPoisonKey(
  accountId: string,
  chatMid: string,
  groupKeyId: number | null,
  senderKeyId: number | null,
  receiverKeyId: number | null,
): string {
  return `${accountId}:${chatMid}|${groupKeyId ?? ""}|${senderKeyId ?? ""}|${receiverKeyId ?? ""}`;
}

/** バッチ側の事前判定用: このメッセージの鍵ペアがポイズン済みか（鍵取得を伴わない） */
export function isDecryptRetryPoisoned(accountId: string, chatMid: string, msg: any): boolean {
  if (!Array.isArray(msg?.chunks) || msg.chunks.length === 0) return false;
  const isGroupLike = chatMid.startsWith("c") || chatMid.startsWith("r");
  return decryptRetryPoisoned.has(
    decryptRetryPoisonKey(
      accountId,
      chatMid,
      isGroupLike ? groupKeyIdFromMessage(msg) : null,
      chunkKeyId(msg.chunks[3]),
      chunkKeyId(msg.chunks[4]),
    ),
  );
}

export function e2eeChatCacheKey(accountId: string, chatMid: string): string {
  return `${accountId}:${chatMid}`;
}

export async function ensureGroupE2EEKey(
  client: NonNullable<ReturnType<typeof getClient>>,
  accountId: string,
  chatMid: string,
): Promise<void> {
  const isGroupLike = chatMid.startsWith("c") || chatMid.startsWith("r");
  if (!isGroupLike) return;
  const cacheKey = e2eeChatCacheKey(accountId, chatMid);
  if (groupKeyWarm.has(cacheKey) || groupKeyWarmFailed.has(cacheKey)) return;

  // 同時呼び出しの重複抑制
  return groupKeyWarmInflight.dedup(cacheKey, async () => {
    try {
      // 最新鍵だけ先に温める（履歴は prepareGroupKeysForMessages が by-id で補完）
      const last = await client.base.talk.getLastE2EEGroupSharedKey({
        keyVersion: 2,
        chatMid,
      });
      await ensureGroupKeyById(client, chatMid, Number(last.groupKeyId));
      groupKeyWarm.add(cacheKey);
      groupKeyWarmFailed.delete(cacheKey);
      log.debug({ chatMid, groupKeyId: Number(last.groupKeyId) }, "e2ee group key warmed");
    } catch (err) {
      groupKeyWarmFailed.add(cacheKey);
      const msg = err instanceof Error ? err.message : String(err);
      const details = protocolErrorText(err);
      // E2EE 未設定グループは NOT_FOUND が正常。WARN 連打を避ける
      const expectedMissing =
        details.includes("NOT_FOUND") ||
        details.includes("no valid group key") ||
        details.includes("there is no valid group key");
      if (expectedMissing || isRetryPlainError(err)) {
        log.debug({ chatMid, err: msg }, "ensureGroupE2EEKey: no group key (skip)");
        if (isRetryPlainError(err)) noE2eePeers.set(cacheKey, "server-disabled");
      } else {
        log.warn(
          { chatMid, err: msg },
          "ensureGroupE2EEKey warm failed (will not retry until key cache cleared)",
        );
      }
    }
  });
}

// ─── E2EE decrypt ─────────────────────────────

function chunkKeyId(chunk: string | Uint8Array | undefined): number | null {
  if (!chunk) return null;
  const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf-8") : Buffer.from(chunk);
  let value = 0;
  for (const b of bytes) value = value * 256 + b;
  return Number.isFinite(value) ? value : null;
}

/**
 * Vyline 自前の Letter Sealing 実装 (protocol/e2ee/letterSealing.ts) で先に復号を試み、
 * 失敗したら protocol fallback (client.base.e2ee.decryptE2EEMessage) にフォールバックする。
 * 自前実装はグループ鍵を by-id マルチキャッシュから直接引くため、プロトコルスタックの単一
 * キャッシュ実装より履歴復号に強いことがある。失敗しても既存の実装がそのまま
 * セーフティネットになるため、回帰リスクはない。
 */
async function decryptViaLetterSealingOrProtocol(
  client: NonNullable<ReturnType<typeof getClient>>,
  chatMid: string,
  msg: any,
  isSelf: boolean,
): Promise<any> {
  try {
    const rawCt = msg.contentType;
    let contentType = 0;
    if (rawCt === "LOCATION" || rawCt === 15 || rawCt === "15") contentType = 15;
    else if (typeof rawCt === "number" && Number.isFinite(rawCt)) contentType = rawCt;
    else if (rawCt === "NONE" || rawCt === "0" || rawCt === 0) contentType = 0;
    else if (rawCt === "IMAGE" || rawCt === "1") contentType = 1;
    else if (rawCt === "VIDEO" || rawCt === "2") contentType = 2;
    else if (rawCt === "AUDIO" || rawCt === "3") contentType = 3;
    else if (rawCt === "FILE" || rawCt === "14") contentType = 14;
    else if (rawCt === "STICKER" || rawCt === "7") contentType = 7;
    else if (rawCt === "RICH" || rawCt === "17" || rawCt === 17) contentType = 17;
    else if (rawCt === "FLEX" || rawCt === "22" || rawCt === 22) contentType = 22;
    else if (rawCt === "POSTNOTIFICATION" || rawCt === "16" || rawCt === 16) contentType = 16;
    else {
      const metaCt = Number(msg.contentMetadata?.contentType);
      if (Number.isFinite(metaCt)) contentType = metaCt;
    }

    const specVersion = Number(msg.contentMetadata?.e2eeVersion ?? 2);
    const myMid = client.base.profile?.mid ?? "";
    const to = String(msg.to ?? chatMid);
    const from = String(msg.from ?? "");
    const altTo = [chatMid, myMid, to].filter((t) => t && t !== to);

    const result = await decryptLetterSealingMessage(client, {
      to,
      from,
      isSelf,
      chunks: msg.chunks,
      specVersion,
      contentType,
      altTo,
    });
    if (contentType === LETTER_SEALING_CONTENT_TYPE.LOCATION) {
      return { ...msg, location: result.json.location };
    }
    const meta: Record<string, string> = { ...msg.contentMetadata };
    for (const [k, v] of Object.entries(result.json)) {
      if (k === "text") continue;
      meta[k] = typeof v === "string" ? v : JSON.stringify(v);
    }
    return {
      ...msg,
      text: typeof result.json.text === "string" ? result.json.text : "",
      contentMetadata: meta,
    };
  } catch (letterErr) {
    const errMsg = letterErr instanceof Error ? letterErr.message : String(letterErr);
    // GCM 失敗時のみ protocol に 1 回フォールバック（letterSealing 再試行は decryptE2EEMessageSafe 側）
    if (errMsg.includes("missing self privKey")) {
      throw letterErr instanceof Error ? letterErr : new Error(errMsg);
    }
    if (errMsg.includes("unable to authenticate") || errMsg.includes("Unsupported state")) {
      throw letterErr instanceof Error ? letterErr : new Error(errMsg);
    }
    log.debug(
      {
        chatMid,
        msgId: String(msg?.id),
        err: errMsg,
      },
      "letterSealing decrypt failed — falling back to protocol",
    );
    const decrypted = await client.base.e2ee.decryptE2EEMessage(msg as never);
    return { ...msg, ...decrypted };
  }
}

/**
 * グループの復号で読む自己鍵・相手鍵のピンの行が、保存用の鍵の問題で読めないか。
 * 復号の失敗が E2EE の認証失敗に見えるため、グループ鍵を捨てる前に区別する。
 */
export async function hasUnreadableKeyRow(
  client: NonNullable<ReturnType<typeof getClient>>,
  msg: any,
): Promise<boolean> {
  const { storage, profile } = client.base;
  try {
    await storage.get(`e2eeKeys:${chunkKeyId(msg?.chunks?.[3])}`);
    await storage.get(`e2eeKeys:${profile?.mid}`);
    await storage.get(`e2eePeerPins:${msg?.from}`);
    return false;
  } catch {
    return true;
  }
}

export async function decryptE2EEMessageSafe(
  client: NonNullable<ReturnType<typeof getClient>>,
  accountId: string,
  chatMid: string,
  msg: any,
): Promise<any> {
  if (!msg?.chunks || !Array.isArray(msg.chunks) || msg.chunks.length === 0) return msg;

  // contentMetadata が無い場合は初期化
  msg.contentMetadata = msg.contentMetadata ?? {};

  // contentType が数値で来る場合は文字列に正規化
  // decryptE2EEMessage の分岐は "NONE" 文字列、AAD は数値 0 が正しい。
  // 文字列 "NONE" は getIntBytes 経由で 0 になるので分岐用に NONE を維持する。
  const ct = msg.contentType;
  if (ct === 0 || ct === "0") msg.contentType = "NONE";
  else if (ct === 15 || ct === "15") msg.contentType = "LOCATION";
  else if (ct === 16 || ct === "16") msg.contentType = "POSTNOTIFICATION";
  else if (typeof ct === "number") {
    // その他数値はそのまま AAD に使えるよう decryptE2EEDataMessage 経路へ
  }
  // e2eeVersion が無い場合はデフォルト "2" をセット
  if (!msg.contentMetadata.e2eeVersion) {
    msg.contentMetadata.e2eeVersion = "2";
  }

  const isGroupLike = chatMid.startsWith("c") || chatMid.startsWith("r");
  // 鍵ペア単位のポイズンチェックは鍵取得（RPC を伴う）より前に行う。
  // 一度フルリトライまで失敗した鍵ペアは、初回試行ごと鍵取得を繰り返しても
  // 復号できず、回線とキューを占有するだけになる。
  const senderKeyId = chunkKeyId(msg.chunks?.[3]);
  const receiverKeyId = chunkKeyId(msg.chunks?.[4]);
  const groupKeyId = isGroupLike ? groupKeyIdFromMessage(msg) : null;
  const poisonKey = decryptRetryPoisonKey(
    accountId,
    chatMid,
    groupKeyId,
    senderKeyId,
    receiverKeyId,
  );
  if (decryptRetryPoisoned.has(poisonKey)) {
    return msg;
  }
  if (isGroupLike) {
    await ensureGroupE2EEKey(client, accountId, chatMid);
  }

  // 自分が送ったグループ履歴: プロトコルスタックは envelope の senderKeyId で自己鍵を
  // ピン留めするため、共有ストレージの e2eeKeys:<mid> を復号中に一時書き換えする
  // 従来の swap は不要 (同時復号で競合するため廃止)
  const myMid = client.base.profile?.mid;
  const isSelf = Boolean(myMid && String(msg.from) === myMid);

  try {
    return await decryptViaLetterSealingOrProtocol(client, chatMid, msg, isSelf);
  } catch (firstErr) {
    const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    const isMissingKey = firstMsg.includes("missing self privKey");
    const isAuthFail =
      firstMsg.includes("BAD_DECRYPT") ||
      firstMsg.includes("OPENSSL") ||
      firstMsg.includes("unable to authenticate") ||
      firstMsg.includes("Unsupported state");
    if (isMissingKey) {
      // 秘密鍵が無いメッセージはリトライしても復旧しない（dump 再抽出が必要）。
      // この鍵ペアは後続メッセージでも即座に諦める。
      decryptRetryPoisoned.set(poisonKey, true);
      log.warn(
        { accountId, chatMid, msgId: String(msg.id), err: firstMsg },
        "E2EE missing self key — skip retry",
      );
      return msg;
    }
    if (!isAuthFail) throw firstErr;
    if (isGroupLike && (await hasUnreadableKeyRow(client, msg))) {
      decryptRetryPoisoned.set(poisonKey, true);
      log.warn(
        { accountId, chatMid, msgId: String(msg.id) },
        "stored key row is unreadable — keeping group keys",
      );
      return msg;
    }

    const peerMid = isSelf ? String(msg.to ?? chatMid) : String(msg.from ?? chatMid);
    const peerKeyId = isSelf ? receiverKeyId : senderKeyId;

    log.warn(
      { accountId, chatMid, msgId: String(msg.id) },
      "E2EE auth fail — clearing key cache and retrying",
    );

    try {
      const selfKeyId = isSelf ? senderKeyId : receiverKeyId;
      if (selfKeyId !== null) invalidateSelfKeyCache(client, selfKeyId);
      if (!isGroupLike) {
        const clearKey = e2eeChatCacheKey(accountId, chatMid);
        if (!dmPubKeyCleared.has(clearKey)) {
          if (peerMid.startsWith("u") && peerKeyId !== null) {
            invalidatePeerPubCache(client, peerMid, peerKeyId);
            await client.base.storage.delete(peerPubCacheKey(peerMid, peerKeyId));
          }
          if (peerMid.startsWith("u") && senderKeyId !== null) {
            invalidatePeerPubCache(client, peerMid, senderKeyId);
            await client.base.storage.delete(peerPubCacheKey(peerMid, senderKeyId));
          }
          if (peerMid.startsWith("u") && receiverKeyId !== null) {
            invalidatePeerPubCache(client, peerMid, receiverKeyId);
          }
          dmPubKeyCleared.set(clearKey, true);
        }
      } else {
        if (senderKeyId !== null) {
          await client.base.storage.delete(selfPubCacheKey(senderKeyId));
          await client.base.storage.delete(`e2eePublicKeys:${senderKeyId}`);
        }
        // グループ専用。USER チャットで呼ぶと disallowed chatType: USER になる
        const isGroup = chatMid.startsWith("c") || chatMid.startsWith("r");
        if (isGroup) {
          await client.base.storage.delete(`e2eeGroupKeys:${chatMid}`);
          const cacheKey = e2eeChatCacheKey(accountId, chatMid);
          groupKeyWarm.delete(cacheKey);
          groupKeyWarmFailed.delete(cacheKey);
          if (groupKeyId != null) {
            await client.base.storage
              .delete(`e2eeGroupKeys:${chatMid}:${groupKeyId}`)
              .catch(() => undefined);
            await ensureGroupKeyById(client, chatMid, groupKeyId);
          } else {
            await ensureGroupE2EEKey(client, accountId, chatMid);
          }
        }
      }
      // 鍵をクリア／再取得したので、そのチャットの復号済み平文キャッシュも捨てる (M9)。
      // 旧鍵で復号した平文が、鍵の失効後もメモリに残らないようにする。
      clearDecryptedMessageCache(accountId, chatMid);
    } catch (cacheErr) {
      log.warn({ accountId, chatMid, cacheErr }, "e2ee cache clear failed");
    }

    try {
      return await decryptViaLetterSealingOrProtocol(client, chatMid, msg, isSelf);
    } catch (retryErr) {
      try {
        const decrypted = await client.base.e2ee.decryptE2EEMessage(msg as never);
        return { ...msg, ...decrypted };
      } catch (protoErr) {
        const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
        const protoMsg = protoErr instanceof Error ? protoErr.message : String(protoErr);
        log.warn(
          { accountId, chatMid, msgId: String(msg.id), retryErr: retryMsg, protoErr: protoMsg },
          "E2EE decrypt retry failed — returning raw msg",
        );
        // この鍵ペアは当面復号できない。後続メッセージでリトライを打ち切る。
        decryptRetryPoisoned.set(poisonKey, true);
        return msg;
      }
    }
  }
}

const E2EE_ENSURE_TTL_MS = Number(process.env.VYLINE_E2EE_ENSURE_TTL_MS ?? 300_000);

/** Desktop: 起動時に鍵検証済み — 毎リクエスト getE2EEPublicKeys を避ける */
const e2eeIdentityEnsuredAt = new TtlCache<true>({ ttlMs: E2EE_ENSURE_TTL_MS, maxSize: 32 });

export async function ensureE2EEIdentityCached(
  client: NonNullable<ReturnType<typeof getClient>>,
  accountId: string,
  opts?: { forceNewSenderKey?: boolean; allowRegisterNewKey?: boolean; force?: boolean },
): Promise<void> {
  if (!opts?.force && !opts?.forceNewSenderKey && e2eeIdentityEnsuredAt.has(accountId)) {
    return;
  }
  await ensureValidE2EEIdentity(client, opts);
  if (opts?.force || opts?.forceNewSenderKey) invalidateSelfKeyCache(client);
  e2eeIdentityEnsuredAt.set(accountId, true);
}

// ─── E2EE 自己鍵の状態 (#541 イベントの UI 配線) ─────────────

import { getE2EEKeyEvents } from "../../line/e2eeKeyEvents.js";

export type SelfKeyMismatch = {
  keyId: number | string;
  reason: string;
};

export type SelfKeyUnverified = {
  keyId: number | string;
  reason: string;
  /** イベント受信時刻 (ms epoch)。 */
  at: number;
};

export type SelfKeyStatus = {
  /** サーバ登録と不一致の保存鍵。送信鍵には選ばれない。 */
  mismatches: SelfKeyMismatch[];
  /** 照合不能のため未検証で保存された鍵。 */
  unverified: SelfKeyUnverified[];
  /** サーバ登録 keyId 一覧。照合 RPC 失敗時は null（再照合できていない）。 */
  serverKeyIds: number[] | null;
  /** サーバと一致を確認したローカル鍵の keyId 一覧。 */
  matchedKeyIds: (number | string)[];
};

type ServerPublicKeyEntry = {
  keyId?: number;
  keyData?: string | Uint8Array;
  2?: number;
  4?: string | Uint8Array;
};

function serverKeyIdOf(entry: ServerPublicKeyEntry): number | null {
  const id = Number(entry.keyId ?? entry[2]);
  return Number.isFinite(id) ? id : null;
}

function serverKeyDataOf(entry: ServerPublicKeyEntry): Buffer | null {
  const data = entry.keyData ?? entry[4];
  if (data == null) return null;
  if (typeof data === "string") {
    const utf8 = Buffer.from(data, "utf8");
    if (utf8.length === 32) return utf8;
    const b64 = Buffer.from(data, "base64");
    if (b64.length === 32) return b64;
    return utf8;
  }
  return Buffer.from(data);
}

/**
 * 自己鍵の現在状態を返す。#541 のイベントはログイン時の keychain 取り込みで
 * 発火するため backend リスナーでは拾えない場合があり、ここで保存鍵と
 * サーバ登録鍵を再照合して補う。再照合が確定した結果が、記録されたイベント
 * より優先される（一致が確認できれば mismatch / unverified を落とす）。
 */
export async function getSelfKeyStatusForAccount(
  client: NonNullable<ReturnType<typeof getClient>>,
  accountId: string,
): Promise<SelfKeyStatus> {
  const recorded = getE2EEKeyEvents(accountId);
  let serverKeys: ServerPublicKeyEntry[] | null = null;
  try {
    serverKeys = (await client.base.talk.getE2EEPublicKeys()) as ServerPublicKeyEntry[];
  } catch (err) {
    log.warn(
      { accountId, err: err instanceof Error ? err.message : String(err) },
      "self key status: getE2EEPublicKeys failed — returning recorded events only",
    );
  }
  if (!serverKeys) {
    return {
      mismatches: recorded.mismatch
        ? [
            {
              keyId: recorded.mismatch.keyId,
              reason: recorded.mismatch.reason || "privKey does not match server-registered pubKey",
            },
          ]
        : [],
      unverified: recorded.unverified
        ? [
            {
              keyId: recorded.unverified.keyId,
              reason: recorded.unverified.reason,
              at: recorded.unverified.at,
            },
          ]
        : [],
      serverKeyIds: null,
      matchedKeyIds: [],
    };
  }

  const serverKeyIds: number[] = [];
  const mismatches: SelfKeyMismatch[] = [];
  const matchedKeyIds: (number | string)[] = [];
  for (const entry of serverKeys) {
    const keyId = serverKeyIdOf(entry);
    const serverPub = serverKeyDataOf(entry);
    if (keyId === null || !serverPub || serverPub.length === 0) continue;
    serverKeyIds.push(keyId);
    let raw: unknown;
    try {
      raw = await client.base.storage.get(`e2eeKeys:${keyId}`);
    } catch {
      continue;
    }
    if (typeof raw !== "string") continue;
    let priv: Buffer | null = null;
    try {
      const parsed = JSON.parse(raw) as { privKey?: unknown };
      if (typeof parsed.privKey === "string") priv = Buffer.from(parsed.privKey, "base64");
    } catch {
      continue;
    }
    if (!priv || priv.length === 0) continue;
    let ok = false;
    try {
      ok = client.base.e2ee.verifyE2EEKeyPair(priv, serverPub);
    } catch {
      continue;
    }
    if (ok) matchedKeyIds.push(keyId);
    else {
      mismatches.push({
        keyId,
        reason: "privKey does not match server-registered pubKey",
      });
    }
  }

  const matchedSet = new Set(matchedKeyIds.map(String));
  const mismatchSet = new Set(mismatches.map((m) => String(m.keyId)));
  const serverSet = new Set(serverKeyIds.map(String));
  const unverified: SelfKeyUnverified[] = [];
  if (recorded.unverified) {
    const id = String(recorded.unverified.keyId);
    // 一致が確認できた鍵は未確認ではない。mismatch が確定した鍵も unverified ではない。
    if (!matchedSet.has(id) && !mismatchSet.has(id)) {
      unverified.push({
        keyId: recorded.unverified.keyId,
        reason: recorded.unverified.reason,
        at: recorded.unverified.at,
      });
    }
  }
  // 記録された mismatch のうち、再照合で mismatch として出なかったものは、
  // サーバ登録が残っている場合に限り維持する（保存鍵の削除・差し替えで
  // 再照合が判定不能になった場合の取りこぼし防止）。
  if (recorded.mismatch) {
    const id = String(recorded.mismatch.keyId);
    if (!matchedSet.has(id) && !mismatchSet.has(id) && serverSet.has(id)) {
      mismatches.push({
        keyId: recorded.mismatch.keyId,
        reason: recorded.mismatch.reason || "privKey does not match server-registered pubKey",
      });
    }
  }
  return { mismatches, unverified, serverKeyIds, matchedKeyIds };
}

/**
 * 自己鍵の再確認（ダイアログの [鍵の状態を再確認する]）。
 * ensureValidE2EEIdentity は新規登録しない（forceNewSenderKey /
 * allowRegisterNewKey を渡さない）ため、スマホ公式のレターシーリングを
 * 壊さない。送信鍵の選び直しと status の再取得まで行う。
 */
export async function recheckSelfKeyForAccount(
  client: NonNullable<ReturnType<typeof getClient>>,
  accountId: string,
): Promise<{
  identity: import("@vyline-dev/protocol").E2EEIdentityStatus;
  status: SelfKeyStatus;
}> {
  const identity = await ensureValidE2EEIdentity(client, {});
  invalidateSelfKeyCache(client);
  e2eeIdentityEnsuredAt.set(accountId, true);
  const status = await getSelfKeyStatusForAccount(client, accountId);
  return { identity, status };
}

const E2EE_RECOVERY_CODES: Record<string, number> = {
  NOT_FOUND: 5,
  E2EE_UPDATE_SENDER_KEY: 83,
  E2EE_RETRY_PLAIN: 98,
  E2EE_RECREATE_GROUP_KEY: 99,
};

function findStructuredException(
  value: unknown,
  depth = 0,
): { code?: unknown; reason?: unknown } | null {
  if (!value || typeof value !== "object" || depth > 2) return null;
  const obj = value as Record<string, unknown>;
  if (
    typeof obj.code === "string" ||
    typeof obj.code === "number" ||
    typeof obj.reason === "string"
  ) {
    return obj;
  }
  for (const key of Object.keys(obj)) {
    const found = findStructuredException(obj[key], depth + 1);
    if (found) return found;
  }
  return null;
}

export function protocolErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (!error || typeof error !== "object") return message;
  const fields = findStructuredException((error as { data?: unknown }).data);
  if (!fields) return message;
  const rawCode = fields.code;
  const namedCode = Object.entries(E2EE_RECOVERY_CODES).find(
    ([name, num]) => rawCode === name || rawCode === num || rawCode === String(num),
  )?.[0];
  const code =
    namedCode ??
    (typeof rawCode === "string" ? rawCode : typeof rawCode === "number" ? String(rawCode) : "");
  const reason = typeof fields.reason === "string" ? fields.reason : "";
  return [message, code, reason].filter(Boolean).join(" ");
}

export function isSenderKeyError(error: unknown): boolean {
  const errMsg = protocolErrorText(error);
  return errMsg.includes("E2EE_UPDATE_SENDER_KEY") || errMsg.includes("invalid sender key");
}

export function isGroupKeyRecreateError(error: unknown): boolean {
  const errMsg = protocolErrorText(error);
  return errMsg.includes("E2EE_RECREATE_GROUP_KEY") || errMsg.includes("old group key");
}

/** グループにまだ共有鍵が無い（初回 E2EE 送信前） */
export function isMissingGroupKeyError(error: unknown): boolean {
  const errMsg = protocolErrorText(error);
  const lower = errMsg.toLowerCase();
  return (
    errMsg.includes("no valid group key") ||
    (errMsg.includes("NOT_FOUND") &&
      (lower.includes("group key") ||
        lower.includes("groupsharedkey") ||
        lower.includes("e2eegroupsharedkey")))
  );
}

export function isRetryPlainError(error: unknown): boolean {
  const errMsg = protocolErrorText(error);
  const lower = errMsg.toLowerCase();
  return errMsg.includes("E2EE_RETRY_PLAIN") || lower.includes("member settings off");
}

/**
 * グループ宛送信前: 最新共有鍵を用意。無ければ新規 register。
 * （uploadMediaByE2EE / Letter Sealing は鍵無しだと NOT_FOUND で落ちる）
 */
export async function ensureGroupKeyReadyForSend(
  client: NonNullable<ReturnType<typeof getClient>>,
  accountId: string,
  chatMid: string,
): Promise<void> {
  if (!(chatMid.startsWith("c") || chatMid.startsWith("r"))) return;

  const cacheKey = e2eeChatCacheKey(accountId, chatMid);
  groupKeyWarm.delete(cacheKey);
  groupKeyWarmFailed.delete(cacheKey);

  try {
    const last = await client.base.talk.getLastE2EEGroupSharedKey({
      keyVersion: 2,
      chatMid,
    });
    await ensureGroupKeyById(client, chatMid, Number(last.groupKeyId));
    groupKeyWarm.add(cacheKey);
    return;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isRetryPlainError(err)) {
      noE2eePeers.set(cacheKey, "server-disabled");
      log.debug({ accountId, chatMid, err: msg }, "ensureGroupKeyReadyForSend: retry plain");
      return;
    }
    if (!isMissingGroupKeyError(err)) {
      log.warn({ accountId, chatMid, err: msg }, "ensureGroupKeyReadyForSend: getLast failed");
      throw err;
    }
  }

  log.info({ accountId, chatMid }, "no group E2EE key — registering new shared key for send");
  await recreateE2EEGroupKey(client, chatMid);
  groupKeyWarm.delete(cacheKey);
  groupKeyWarmFailed.delete(cacheKey);
  groupKeyWarm.add(cacheKey);
}

export function isE2EESendError(error: unknown): boolean {
  const errMsg = protocolErrorText(error);
  return (
    errMsg.includes("E2EE") ||
    errMsg.includes("BAD_DECRYPT") ||
    errMsg.includes("OPENSSL") ||
    errMsg.includes("Not support E2EE") ||
    errMsg.includes("NoE2EEKey") ||
    errMsg.includes("Invalid mid") ||
    errMsg.includes("invalid sender key")
  );
}

/** 送信者鍵を作り直しても invalid sender key が続いたチャット。続けて作り直さないための短い記録。 */
export const senderKeyRotationFailed = new TtlCache<true>({ ttlMs: 60_000, maxSize: 512 });

/** 平文でしか送れないと確定した理由 */
type NoE2eeReason = "peer-no-e2ee" | "server-disabled";

/**
 * E2EE 非対応と判明した相手（公式アカウント等）と、その理由。TTL 付き（既定 30 分）で、
 * 期限切れで再プローブする。旧 KeyedSet は恒久的な平文扱いだったため廃止。
 * `VYLINE_NO_E2EE_PEER_TTL_MS` で変更可。
 */
const NO_E2EE_PEER_TTL_MS = Number(process.env.VYLINE_NO_E2EE_PEER_TTL_MS ?? 30 * 60_000);
export const noE2eePeers = new TtlCache<NoE2eeReason>({
  ttlMs:
    Number.isFinite(NO_E2EE_PEER_TTL_MS) && NO_E2EE_PEER_TTL_MS > 0
      ? NO_E2EE_PEER_TTL_MS
      : 30 * 60_000,
  maxSize: 512,
});

/**
 * 相手が非対応か、サーバー側で暗号化が無効だと分かるエラーなら、記録して理由を返す。
 * 自分の鍵が無い（NoE2EEKey）だけでは相手が非対応とは言えない。グループの
 * "Not support E2EE" はメンバー 1 人の鍵の話なので、どちらも記録しない。
 */
export function markNoE2eePeer(
  accountId: string,
  chatMid: string,
  error: unknown,
): NoE2eeReason | undefined {
  let reason: NoE2eeReason | undefined;
  if (isRetryPlainError(error)) reason = "server-disabled";
  else if (chatMid.startsWith("u") && isNotSupportE2EEError(error)) reason = "peer-no-e2ee";
  if (reason) noE2eePeers.set(e2eeChatCacheKey(accountId, chatMid), reason);
  return reason;
}

/** 鍵の問い合わせに「E2EE 非対応」と返ったエラーか。stack の InternalError は name に種別が入る。 */
export function isNotSupportE2EEError(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === "Not support E2EE") ||
    protocolErrorText(error).includes("Not support E2EE")
  );
}

/** 1:1 の相手が E2EE に非対応かを送信前に確かめる。問い合わせに失敗したら判定しない。 */
export async function probeNoE2eePeer(
  client: NonNullable<ReturnType<typeof getClient>>,
  accountId: string,
  chatMid: string,
): Promise<NoE2eeReason | undefined> {
  if (!chatMid.startsWith("u")) return undefined;
  try {
    const { specVersion } = await client.base.talk.negotiateE2EEPublicKey({ mid: chatMid });
    if (Number(specVersion) !== -1) return undefined;
  } catch (err) {
    log.debug({ accountId, chatMid, err }, "probeNoE2eePeer failed");
    return undefined;
  }
  noE2eePeers.set(e2eeChatCacheKey(accountId, chatMid), "peer-no-e2ee");
  return "peer-no-e2ee";
}

/** 自分の鍵が無いというエラーか。相手が対応しているかは、これだけでは分からない。 */
export function isNoSelfKeyError(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === "NoE2EEKey") ||
    protocolErrorText(error).includes("NoE2EEKey")
  );
}

/**
 * 平文でしか送れないと分かるエラーなら、記録して理由を返す。自分の鍵が無いときは
 * 相手の鍵の問い合わせまで進んでいないので、相手側をここで確かめる。
 */
export async function resolveNoE2eePeer(
  client: NonNullable<ReturnType<typeof getClient>>,
  accountId: string,
  chatMid: string,
  error: unknown,
): Promise<NoE2eeReason | undefined> {
  const reason = markNoE2eePeer(accountId, chatMid, error);
  if (reason || !isNoSelfKeyError(error)) return reason;
  return await probeNoE2eePeer(client, accountId, chatMid);
}

/** 平文フォールバックの確認要求理由 */
export type PlainSendReason = NoE2eeReason | "encrypt-failed" | "multi-image";

/**
 * 平文フォールバックの許可。
 * - `true`: 理由を問わず許可（利用者が確認した後や、確認を出せない自動化用）
 * - `"unsupported"`: 相手が非対応か、サーバー側で暗号化が無効なときだけ許可
 */
export type AllowPlain = boolean | "unsupported";

/**
 * E2EE 送信ができず平文フォールバックになる場合に投げる。
 * fail-closed: 呼び出し側の明示的な allowPlain なしに平文では送らない。
 * handleError が 409 `{ plainSendRequiresConfirmation: true }` に変換する。
 */
export class PlainSendConfirmRequiredError extends Error {
  readonly code = "E2EE_PLAIN_CONFIRM_REQUIRED";
  readonly reason: PlainSendReason;
  constructor(reason: PlainSendReason) {
    super(`plain send requires confirmation (${reason})`);
    this.name = "PlainSendConfirmRequiredError";
    this.reason = reason;
  }
}

/**
 * fail-closed: この理由での平文送信が許可されていなければ、確認要求エラーを投げる。
 * 暗号化して送ったことがある相手が非対応と返ったときは、自動では平文にしない。
 */
export async function assertPlainAllowed(
  client: NonNullable<ReturnType<typeof getClient>>,
  chatMid: string,
  reason: PlainSendReason,
  allowPlain: AllowPlain | undefined,
): Promise<void> {
  if (allowPlain === true) return;
  if (reason === "peer-no-e2ee" && (await getPeerKeyPin(client, chatMid))) {
    throw new PlainSendConfirmRequiredError("encrypt-failed");
  }
  if (allowPlain === "unsupported" && (reason === "peer-no-e2ee" || reason === "server-disabled")) {
    return;
  }
  throw new PlainSendConfirmRequiredError(reason);
}

// ─── E2EE: 相手公開鍵の TOFU ピン (H2) ───────────────

/** 相手のピン留め公開鍵＋最新の鍵変更記録 (UI 表示・確認フロー用)。 */
export interface PeerKeyStatus {
  pin: PeerKeyPin | null;
  lastChange: PeerKeyChange | null;
}

export async function getPeerKeyStatusForAccount(
  accountId: string,
  mid: string,
): Promise<PeerKeyStatus> {
  const client = requireClient(accountId);
  const [pin, lastChange] = await Promise.all([
    getPeerKeyPin(client, mid),
    getPeerKeyChange(client, mid),
  ]);
  return { pin, lastChange };
}

/**
 * ユーザー確認後の新鍵受け入れ。expectedNewFingerprint を渡した場合は
 * サーバから改めて negotiate し直し、確認したフィンガープリントと一致する
 * 場合のみピンを更新する。省略した場合は記録済みの変更を確認済みにするだけ
 * (受信側で既にピンが更新済みのケース用)。
 */
export async function acceptPeerKeyChangeForAccount(
  accountId: string,
  mid: string,
  expectedNewFingerprint?: string,
): Promise<PeerKeyStatus> {
  const client = requireClient(accountId);
  const { pin, change } = await acceptPeerKeyChange(client, mid, expectedNewFingerprint);
  return { pin, lastChange: change };
}

export { isPeerKeyChangedError };

/** 相手の公開鍵が変わったか不正で、平文にも落とさず送信を止めるべきエラーか。 */
export function isPeerKeyBlockedError(err: unknown): boolean {
  return (
    isPeerKeyChangedError(err) ||
    (err as { code?: unknown } | null)?.code === "E2EE_PEER_KEY_INVALID"
  );
}
