/**
 * lineService/e2ee.ts — E2EE。
 * グループ鍵の確保・再作成、Letter Sealing / protocol 復号、送信時の鍵エラー判定。
 */

import type { getClient } from "../../line/clientManager.js";
import { peerPubCacheKey, selfPubCacheKey } from "@vyline/protocol/e2ee/pubCacheKeys";
import {
  ensureValidE2EEIdentity,
  ensureGroupKeyById,
  groupKeyIdFromMessage,
  recreateE2EEGroupKey,
  decryptLetterSealingMessage,
  invalidatePeerPubCache,
  LETTER_SEALING_CONTENT_TYPE,
} from "@vyline/protocol";
import { deleteAccountPrefixed, log } from "./runtime.js";

// ─── E2EE: グループ鍵（Desktop/Android 準拠 by-id）──────────

export const groupKeyWarm = new Set<string>();

/** 一覧のプレビュー復号を走らせているアカウント（定期の再取得で重ねない） */
export const previewEnrichInflight = new Set<string>();

/** プレビュー復号失敗は短時間だけ抑止し、記録数も上限を設ける */
export const previewDecryptFailed = new Map<string, number>();

/** warm 失敗済み（秘密鍵欠落など）。毎回 API 連打しない */
export const groupKeyWarmFailed = new Set<string>();

/** warm 進行中。同時呼び出しの重複を防ぐ */
const groupKeyWarmInflight = new Map<string, Promise<void>>();

/** DM 公開鍵キャッシュ掃除を msg ごとに繰り返さない */
const dmPubKeyCleared = new Set<string>();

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
  const inflight = groupKeyWarmInflight.get(cacheKey);
  if (inflight) return inflight;

  const task: Promise<void> = (async () => {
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
        if (isRetryPlainError(err)) noE2eePeers.add(cacheKey);
      } else {
        log.warn(
          { chatMid, err: msg },
          "ensureGroupE2EEKey warm failed (will not retry until key cache cleared)",
        );
      }
    } finally {
      groupKeyWarmInflight.delete(cacheKey);
    }
  })();

  groupKeyWarmInflight.set(cacheKey, task);
  return task;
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
  if (isGroupLike) {
    await ensureGroupE2EEKey(client, accountId, chatMid);
  }

  // 自分が送ったグループ履歴: プロトコルスタックは mid 既定の「最新」pub を使うため、
  // envelope の senderKeyId に合わせて一時的に mid 鍵を差し替える
  const myMidForSwap = client.base.profile?.mid;
  const isSelf = Boolean(myMidForSwap && String(msg.from) === myMidForSwap);
  const senderKeyIdForSwap = chunkKeyId(msg.chunks?.[3]);
  let swappedMidKey: string | null = null;
  if (isGroupLike && isSelf && senderKeyIdForSwap != null && myMidForSwap) {
    try {
      const byId = await client.base.storage.get(`e2eeKeys:${senderKeyIdForSwap}`);
      if (byId && typeof byId === "string") {
        const prev = await client.base.storage.get(`e2eeKeys:${myMidForSwap}`);
        swappedMidKey = typeof prev === "string" ? prev : null;
        await client.base.storage.set(`e2eeKeys:${myMidForSwap}`, byId);
      }
    } catch {
      /* ignore */
    }
  }

  try {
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
        // 秘密鍵が無いメッセージはリトライしても復旧しない（dump 再抽出が必要）
        log.warn(
          { accountId, chatMid, msgId: String(msg.id), err: firstMsg },
          "E2EE missing self key — skip retry",
        );
        return msg;
      }
      if (!isAuthFail) throw firstErr;

      log.warn(
        { accountId, chatMid, msgId: String(msg.id) },
        "E2EE auth fail — clearing key cache and retrying",
      );

      const senderKeyId = chunkKeyId(msg.chunks?.[3]);
      const receiverKeyId = chunkKeyId(msg.chunks?.[4]);
      const peerMid = isSelf ? String(msg.to ?? chatMid) : String(msg.from ?? chatMid);
      const peerKeyId = isSelf ? receiverKeyId : senderKeyId;
      const groupKeyId = isGroupLike ? groupKeyIdFromMessage(msg) : null;
      try {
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
            dmPubKeyCleared.add(clearKey);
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
          return msg;
        }
      }
    }
  } finally {
    if (swappedMidKey != null && myMidForSwap) {
      await client.base.storage
        .set(`e2eeKeys:${myMidForSwap}`, swappedMidKey)
        .catch(() => undefined);
    }
  }
}

/** Desktop: 起動時に鍵検証済み — 毎リクエスト getE2EEPublicKeys を避ける */
const e2eeIdentityEnsuredAt = new Map<string, number>();

const E2EE_ENSURE_TTL_MS = Number(process.env.VYLINE_E2EE_ENSURE_TTL_MS ?? 300_000);

export async function ensureE2EEIdentityCached(
  client: NonNullable<ReturnType<typeof getClient>>,
  accountId: string,
  opts?: { forceNewSenderKey?: boolean; allowRegisterNewKey?: boolean; force?: boolean },
): Promise<void> {
  const now = Date.now();
  const last = e2eeIdentityEnsuredAt.get(accountId) ?? 0;
  if (!opts?.force && !opts?.forceNewSenderKey && now - last < E2EE_ENSURE_TTL_MS) {
    return;
  }
  await ensureValidE2EEIdentity(client, opts);
  e2eeIdentityEnsuredAt.set(accountId, now);
}

/**
 * メッセージ送信 (Letter Sealing E2EE 対応)。
 *
 * @vyline/protocol の encryptLetterSealingMessage で自前に暗号化した chunks を
 * 直接 sendMessage に渡す (プロトコルスタック標準の「e2ee:true を渡して内部で再帰的に
 * encrypt-then-resend する」実装には依存しない)。失敗した場合は sender key
 * ローテート → プレーンテキストの順にフォールバックする。
 */
function protocolErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (!error || typeof error !== "object") return message;
  const data = (error as { data?: unknown }).data;
  if (!data || typeof data !== "object") return message;
  const fields = data as { code?: unknown; reason?: unknown };
  const code = typeof fields.code === "string" ? fields.code : "";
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
      noE2eePeers.add(cacheKey);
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

export const noE2eePeers = new Set<string>();

export function markNoE2eePeer(accountId: string, chatMid: string, error: unknown): void {
  const errMsg = protocolErrorText(error);
  if (
    errMsg.includes("Not support E2EE") ||
    errMsg.includes("NoE2EEKey") ||
    errMsg.includes("E2EE_RETRY_PLAIN")
  ) {
    noE2eePeers.add(e2eeChatCacheKey(accountId, chatMid));
  }
}

/** ログアウト/アカウント切替時にこのモジュールの揮発キャッシュを解放する。 */
export function clearE2eeCachesForAccount(accountId: string): void {
  deleteAccountPrefixed(groupKeyWarmInflight, accountId);
  deleteAccountPrefixed(groupKeyWarm, accountId);
  deleteAccountPrefixed(groupKeyWarmFailed, accountId);
  deleteAccountPrefixed(dmPubKeyCleared, accountId);
  deleteAccountPrefixed(noE2eePeers, accountId);
  e2eeIdentityEnsuredAt.delete(accountId);
}
