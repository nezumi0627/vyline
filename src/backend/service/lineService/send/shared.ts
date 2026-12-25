/**
 * lineService/send/shared.ts — 送信系: 送信済みメッセージの保存ヘルパー・共用型・定数。
 *
 * lineService/send.ts から挙動を変えずに切り出したもの。
 */

import type { Message } from "@vyline/types";
import { upsertMessages } from "../../../storage/chatStore.js";
import { log } from "../runtime.js";
import { logMessageAsync, mapDecodedRawToMessage } from "../messages.js";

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
 * 送信前のブロックチェックに使う RPC タイムアウト。
 * 通常の取得（8s）と同じだと、回線混雑時にチェックだけで送信全体の
 * 待ち時間を食い潰す（実測: blocked 8s + 送信 race 15s = 23s で 504）。
 * チェックは失敗しても stale/空リストで送信を続行できるため、送信パスでは
 * 短く打ち切り、本体の送信 RPC に予算を残す。
 */
export const SEND_BLOCKED_CHECK_TIMEOUT_MS = Number(
  process.env.VYLINE_SEND_BLOCKED_TIMEOUT_MS ?? 2_000,
);
