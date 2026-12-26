/**
 * lineService/send/shared.ts — 送信系: 送信済みメッセージの保存ヘルパー・共用型・定数。
 *
 * lineService/send.ts から挙動を変えずに切り出したもの。
 */

import type { Message } from "@vyline/types";
import { upsertMessages } from "../../../storage/chatStore.js";
import { log, type requireClient } from "../runtime.js";
import { logMessageAsync, mapDecodedRawToMessage } from "../messages.js";
import {
  type AllowPlain,
  assertPlainAllowed,
  e2eeChatCacheKey,
  ensureE2EEIdentityCached,
  isE2EESendError,
  isPeerKeyBlockedError,
  isSenderKeyError,
  noE2eePeers,
  type PlainSendReason,
  resolveNoE2eePeer,
} from "../e2ee.js";

export type SendResult = { message: Message | null; e2ee: boolean };

export async function rememberSentRaw(
  accountId: string,
  chatMid: string,
  myMid: string,
  sent: any,
): Promise<Message | null> {
  if (!sent || typeof sent !== "object") return null;
  try {
    const raw = sent as Record<string, unknown>;
    const message = mapDecodedRawToMessage(raw, myMid);
    await upsertMessages(accountId, chatMid, [
      { ...message, chatMid, savedAt: new Date().toISOString() },
    ]);
    logMessageAsync(accountId, chatMid, message);
    return message;
  } catch (err) {
    log.debug({ accountId, chatMid, err }, "rememberSentRaw failed");
    return null;
  }
}

/**
 * 暗号化して送り、できなければ許可された範囲で平文にする（スタンプ・絵文字用）。
 * `send` は暗号化した結果を受け取り、平文のときは null を受け取る。
 *
 * 送信 RPC に入った後の失敗は、サーバーが E2EE の理由で断ったときだけ平文に回す。
 * 接続エラーは届いたか分からず、送信制限は再送してはいけないので、そのまま投げる。
 */
export async function sendSealedOrPlain<Envelope, Sent>(args: {
  client: ReturnType<typeof requireClient>;
  accountId: string;
  chatMid: string;
  allowPlain: AllowPlain | undefined;
  encrypt: () => Promise<Envelope>;
  send: (envelope: Envelope | null) => Promise<Sent>;
}): Promise<{ sent: Sent; e2ee: boolean }> {
  const { client, accountId, chatMid, allowPlain, encrypt, send } = args;
  let reason: PlainSendReason | undefined = noE2eePeers.get(e2eeChatCacheKey(accountId, chatMid));
  if (!reason) {
    let encryptCompleted = false;
    try {
      await ensureE2EEIdentityCached(client, accountId);
      const envelope = await encrypt();
      encryptCompleted = true;
      return { sent: await send(envelope), e2ee: true };
    } catch (err) {
      // TOFU ピンと違うか不正な相手公開鍵では送信を止める。平文フォールバックへは落とさない。
      if (isPeerKeyBlockedError(err)) throw err;
      reason = await resolveNoE2eePeer(client, accountId, chatMid, err);
      if (!reason && encryptCompleted && !isE2EESendError(err) && !isSenderKeyError(err)) throw err;
      reason ??= "encrypt-failed";
      const errMsg = err instanceof Error ? err.message : String(err);
      log.warn({ accountId, chatMid, reason, errMsg }, "e2ee send failed");
    }
  }
  await assertPlainAllowed(client, chatMid, reason, allowPlain);
  return { sent: await send(null), e2ee: false };
}

/**
 * 送信前のブロックチェックに使う RPC タイムアウト。
 * 通常の取得（8s）と同じだと、回線混雑時にチェックだけで送信全体の
 * 待ち時間を食い潰す（実測: blocked 8s + 送信 race 15s = 23s で 504）。
 * チェックは失敗しても stale/空リストで送信を続行できるため、送信パスでは
 * 短く打ち切り、本体の送信 RPC に予算を残す。
 */
export const SEND_BLOCKED_CHECK_TIMEOUT_MS = Number(
  process.env.VYLINE_SEND_BLOCKED_TIMEOUT_MS ?? 2_000,
);
