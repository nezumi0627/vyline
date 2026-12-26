/**
 * lineService/send/manage.ts — 送信系: 絵文字・取消・編集・リアクション。
 *
 * lineService/send.ts から挙動を変えずに切り出したもの。
 */

import type { Message } from "@vyline/types";
import { canUnsendMessage } from "@vyline/types";
import { runSendRpc } from "../../../line/clientManager.js";
import { encryptLetterSealingMessage, LETTER_SEALING_CONTENT_TYPE } from "@vyline-dev/protocol";
import {
  upsertMessages,
  markMessageRevoked,
  findStoredMessageById,
} from "../../../storage/chatStore.js";
import { assertChatUnlocked, log, requireClient, resolveMyMid, withTimeout } from "../runtime.js";
import type { AllowPlain } from "../e2ee.js";
import { fetchPremiumStatus } from "../contacts.js";
import { logMessageAsync, mapDecodedRawToMessage } from "../messages.js";
import { getBlockedContactIdsForSend } from "../groups.js";
import { SEND_BLOCKED_CHECK_TIMEOUT_MS, sendSealedOrPlain } from "./shared.js";

export async function sendLineEmoji(
  accountId: string,
  chatMid: string,
  opts: {
    packageId: string;
    sticonId: string;
    /** 平文フォールバックの明示許可。なしの場合は確認要求エラーを投げる (fail-closed)。 */
    allowPlain?: AllowPlain;
  },
): Promise<{ e2ee: boolean; messageId?: string }> {
  await assertChatUnlocked(accountId, chatMid);
  if (chatMid.startsWith("u")) {
    const blocked = await getBlockedContactIdsForSend(accountId, {
      timeoutMs: SEND_BLOCKED_CHECK_TIMEOUT_MS,
    });
    if (blocked.includes(chatMid)) {
      log.info({ accountId, chatMid }, "sendLineEmoji blocked: user is blocked");
      return { e2ee: true };
    }
  }
  return runSendRpc(accountId, async () => {
    const client = requireClient(accountId);
    const myMid = await resolveMyMid(client, accountId);
    const text = "\uFFFC";
    const replace = JSON.stringify({
      sticon: {
        resources: [
          {
            S: 0,
            E: 1,
            productId: opts.packageId,
            sticonId: opts.sticonId,
            version: 1,
            resourceType: "STATIC",
          },
        ],
      },
    });
    const contentMetadata: Record<string, string> = {
      REPLACE: replace,
      STICON_OWNERSHIP: JSON.stringify([opts.packageId]),
    };

    const { sent, e2ee } = await sendSealedOrPlain({
      client,
      accountId,
      chatMid,
      allowPlain: opts.allowPlain,
      encrypt: () =>
        encryptLetterSealingMessage(client, {
          to: chatMid,
          from: myMid,
          contentType: LETTER_SEALING_CONTENT_TYPE.TEXT,
          payload: { text },
        }),
      send: (envelope) =>
        client.base.talk.sendMessage({
          to: chatMid,
          text,
          contentMetadata: { ...contentMetadata, ...envelope?.contentMetadata },
          contentType: "NONE",
          ...(envelope ? { chunks: envelope.chunks } : {}),
          e2ee: envelope !== null,
        }),
    });
    log.info(
      { accountId, chatMid, packageId: opts.packageId, sticonId: opts.sticonId },
      "line emoji sent",
    );
    return { e2ee, ...(sent?.id ? { messageId: String(sent.id) } : {}) };
  });
}

/** メッセージ送信取り消し */
export async function unsendMessage(accountId: string, messageId: string): Promise<void> {
  // 送信と同じキューで直列化（送信中と同時に H2 セッションを使うと取り消しが落ちることがある）
  return runSendRpc(accountId, async () => {
    const found = await findStoredMessageById(accountId, messageId);
    if (!found) {
      throw new Error("MESSAGE_NOT_DESTRUCTIBLE: message timestamp unavailable");
    }
    const chatMid = found.chatMid;
    if (chatMid) await assertChatUnlocked(accountId, chatMid);
    if (found) {
      const stored = found.message;
      if (!stored.isMyMessage) {
        throw new Error("MESSAGE_NOT_OWNED: cannot unsend another user's message");
      }
      if (
        stored.revokedSnapshot ||
        stored.messageState?.startsWith("revoked") ||
        stored.contentType === "UNSENT" ||
        stored.contentType === "UNSEND"
      ) {
        throw new Error("MESSAGE_ALREADY_REVOKED: this message was already unsent once");
      }
      const premium = await fetchPremiumStatus(accountId);
      if (!canUnsendMessage(stored.createdTime, premium.active)) {
        throw new Error("MESSAGE_NOT_DESTRUCTIBLE: message too old");
      }
    }
    const client = requireClient(accountId);
    await client.base.talk.unsendMessage({
      seq: await client.base.getReqseq(),
      messageId,
    });
    if (chatMid) {
      await markMessageRevoked(accountId, chatMid, messageId);
    }
    log.info({ accountId, messageId }, "message unsent");
  });
}

/** メッセージ編集（Desktop: editMessage） */
export async function editMessage(
  accountId: string,
  chatMid: string,
  messageId: string,
  text: string,
): Promise<{ message: Message }> {
  await assertChatUnlocked(accountId, chatMid);
  return runSendRpc(accountId, async () => {
    const client = requireClient(accountId);
    const myMid = await resolveMyMid(client, accountId);
    let res: { message: unknown };
    try {
      res = await client.base.talk.editMessage({
        from: myMid,
        to: chatMid,
        messageId,
        text,
      });
    } catch (err: unknown) {
      const errStr = String(err);
      if (errStr.includes("NOT_PREMIUM") || errStr.includes("non-LYP subscriber")) {
        throw new Error(
          "メッセージ編集はLYPプレミアム会員限定の機能です（LINE仕様により副端末からの編集はLYP会員のみ許可されています）",
        );
      }
      if (errStr.includes("TOO_OLD") || errStr.includes("too old")) {
        throw new Error("メッセージの編集可能時間を過ぎています");
      }
      throw err;
    }
    const mapped = mapDecodedRawToMessage(res.message as unknown as Record<string, unknown>, myMid);
    await upsertMessages(accountId, chatMid, [
      { ...mapped, chatMid, savedAt: new Date().toISOString() },
    ]);
    try {
      logMessageAsync(accountId, chatMid, mapped);
    } catch (err) {
      log.debug({ err }, "logMessageAsync failed during editMessage");
    }
    log.info({ accountId, chatMid, messageId }, "message edited");
    return { message: mapped };
  });
}

/** 編集通知（Desktop: getMessageEditNotice） */
export async function getMessageEditNotice(
  accountId: string,
  chatMid: string,
): Promise<{ count: number; updatedTime: string }> {
  const client = requireClient(accountId);
  const res = await client.base.talk.getMessageEditNotice(chatMid);
  log.info({ accountId, chatMid, res }, "message edit notice");

  // Unix timestamp (ミリ秒想定) を ISO 文字列に変換
  const updatedTime =
    typeof res.updatedTime === "number"
      ? new Date(res.updatedTime).toISOString()
      : String(res.updatedTime);

  return {
    count: res.count,
    updatedTime,
  };
}

/** react RPC は稀に 8s を超えるため専用タイムアウト（通常 15s） */
const REACT_RPC_TIMEOUT_MS = Number(process.env.VYLINE_REACT_RPC_TIMEOUT_MS ?? 15_000);

/** メッセージリアクション — Desktop: TalkService_react */
export async function reactToMessage(
  accountId: string,
  messageId: string,
  reaction: "NICE" | "LOVE" | "FUN" | "AMAZING" | "SAD" | "OMG" | "UNDO",
): Promise<void> {
  const found = await findStoredMessageById(accountId, messageId);
  if (found) await assertChatUnlocked(accountId, found.chatMid);
  const client = requireClient(accountId);
  // react RPC は稀に 8s 超えるため send キュー + 専用タイムアウトで待つ
  await runSendRpc(
    accountId,
    () =>
      withTimeout(
        client.base.talk.react({
          id: BigInt(messageId),
          reaction,
        }),
        REACT_RPC_TIMEOUT_MS,
        "talk.react",
      ),
    { timeoutMs: REACT_RPC_TIMEOUT_MS + 5_000 },
  );
  log.info({ accountId, messageId, reaction }, "reacted");
}
