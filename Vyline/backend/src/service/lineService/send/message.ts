/**
 * lineService/send/message.ts — 送信系: テキスト送信。
 *
 * lineService/send.ts から挙動を変えずに切り出したもの。
 */

import { runSendRpc } from "../../../line/clientManager.js";
import {
  ensureValidE2EEIdentity,
  recreateE2EEGroupKey,
  encryptLetterSealingMessage,
  LETTER_SEALING_CONTENT_TYPE,
} from "@vyline-dev/protocol";
import { assertChatUnlocked, log, requireClient, resolveMyMid } from "../runtime.js";
import {
  e2eeChatCacheKey,
  ensureE2EEIdentityCached,
  ensureGroupE2EEKey,
  ensureGroupKeyReadyForSend,
  groupKeyWarm,
  groupKeyWarmFailed,
  isE2EESendError,
  isGroupKeyRecreateError,
  isMissingGroupKeyError,
  isPeerKeyBlockedError,
  isRetryPlainError,
  isSenderKeyError,
  markNoE2eePeer,
  noE2eePeers,
  PlainSendConfirmRequiredError,
  type PlainSendReason,
} from "../e2ee.js";
import { chatsCache, invalidateBoxCursorCache, invalidateMessageBoxesCache } from "../chatCache.js";
import { getBlockedContactIdsForSend } from "../groups.js";
import { SEND_BLOCKED_CHECK_TIMEOUT_MS, rememberSentRaw } from "./shared.js";
import type { SendResult } from "./shared.js";

interface SendMessageOptions {
  /** 返信先メッセージ ID。指定すると LINE の「返信」機能として送られる (見た目だけの引用ではない) */
  relatedMessageId?: string;
  /** REPLACE（絵文字）等の本文置換メタデータ */
  contentMetadata?: Record<string, string>;
  /** ミュート（サイレント）送信: contentMetadata に NOTIFICATION_DISABLED="true" を付与 */
  mute?: boolean;
  /**
   * 平文フォールバックの明示許可。なしの場合、E2EE が使えないときは
   * PlainSendConfirmRequiredError を投げて平文では送らない (fail-closed)。
   */
  allowPlain?: boolean;
}

/** 送信結果。`e2ee: false` は平文で送信されたことを意味する（未送信の場合は true）。 */

/**
 * メッセージ送信 (Letter Sealing E2EE 対応)。
 *
 * @vyline-dev/protocol の encryptLetterSealingMessage で自前に暗号化した chunks を
 * 直接 sendMessage に渡す (プロトコルスタック標準の「e2ee:true を渡して内部で再帰的に
 * encrypt-then-resend する」実装には依存しない)。失敗した場合は sender key の
 * ローテートやグループ鍵の再作成を試して E2EE で再送する。平文に落とすのは
 * allowPlain を明示したときだけで、それ以外は送信せずエラーで止まる。
 */
export async function sendMessage(
  accountId: string,
  chatMid: string,
  text: string,
  opts: SendMessageOptions = {},
): Promise<SendResult> {
  await assertChatUnlocked(accountId, chatMid);
  // ブロック中の友だちには送信しない（サーバ側でも防ぐ）
  if (chatMid.startsWith("u")) {
    const blocked = await getBlockedContactIdsForSend(accountId, {
      timeoutMs: SEND_BLOCKED_CHECK_TIMEOUT_MS,
    });
    if (blocked.includes(chatMid)) {
      log.info({ accountId, chatMid }, "send blocked: user is blocked");
      return { message: null, e2ee: true };
    }
  }
  return runSendRpc(accountId, async () => {
    const client = requireClient(accountId);

    const myMid = await resolveMyMid(client, accountId);
    const isGroupLike = chatMid.startsWith("c") || chatMid.startsWith("r");
    const e2eeKey = e2eeChatCacheKey(accountId, chatMid);
    let skipE2ee = noE2eePeers.has(e2eeKey);
    // 平文に落とす場合の確認要求理由（既知の非 E2EE 相手が既定）。
    let plainReason: PlainSendReason | undefined = skipE2ee ? "peer-no-e2ee" : undefined;
    // 既知の非 E2EE 相手（公式アカウント等）では identity の ensure を待たない。
    // ensure は失敗しても握りつぶされるが、回線混雑時はプロトコル RPC の
    // タイムアウト（最大 30s）を送信のたびに払うことになるため。
    if (!skipE2ee) {
      try {
        await ensureE2EEIdentityCached(client, accountId);
      } catch (err) {
        log.warn({ accountId, err }, "E2EE ensure before send failed");
      }
    }

    if (isGroupLike && !skipE2ee) {
      try {
        // キャッシュを活かす: 既に warm 済みなら API をスキップ
        await ensureGroupE2EEKey(client, accountId, chatMid);
        // ensureGroupKeyReadyForSend は内部で groupKeyWarm をクリアするため、
        // warm 失敗時のみ（＝鍵不在時のみ）新規 register する
        if (groupKeyWarmFailed.has(e2eeKey)) {
          groupKeyWarmFailed.delete(e2eeKey);
          await ensureGroupKeyReadyForSend(client, accountId, chatMid);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isRetryPlainError(err)) {
          // サーバーが「このグループは E2EE 無効なので平文で送れ」と指示している。
          // ensureGroupKeyReadyForSend 内の register で例外になるため、ここで受けて
          // 平文パスへ落とす（以降このグループは noE2eePeers で E2EE をスキップ）。
          log.info(
            { accountId, chatMid, err: msg },
            "group E2EE disabled by server — sending plain",
          );
          skipE2ee = true;
          plainReason = "server-disabled";
        } else {
          throw err;
        }
      }
    }

    // ensureGroupE2EEKey / ensureGroupKeyReadyForSend は server-disabled を
    // 握り潰して noE2eePeers へ記録するため、ここで再確認する。
    if (!skipE2ee && noE2eePeers.has(e2eeKey)) {
      skipE2ee = true;
      plainReason = "server-disabled";
    }

    const relatedMessageId = opts.relatedMessageId;
    const relatedOpt = relatedMessageId ? { relatedMessageId } : {};

    // ミュート送信: NOTIFICATION_DISABLED="true" を contentMetadata に付与 (HAR 実値確認: 21 bytes)
    const baseContentMetadata: Record<string, string> = { ...opts.contentMetadata };
    if (opts.mute) {
      baseContentMetadata.NOTIFICATION_DISABLED = "true";
    }

    // 暗号化段（相手の鍵取得＋封緘）まで完了したか。送信 RPC と暗号化段では
    // 失敗時の扱いが違う: 暗号化段の失敗ではまだ何も送られていないので
    // 平文フォールバックが安全だが、送信 RPC のタイムアウトは結果不明
    // （二重送信の恐れ）なのでフォールバックしない。
    let encryptCompleted = false;
    const tryE2eeSend = async () => {
      encryptCompleted = false;
      const envelope = await encryptLetterSealingMessage(client, {
        to: chatMid,
        from: myMid,
        contentType: LETTER_SEALING_CONTENT_TYPE.TEXT,
        payload: { text },
      });
      encryptCompleted = true;
      const request = {
        to: chatMid,
        contentType: "NONE",
        // REPLACE（絵文字）等のメタデータを E2EE エンベロープと併せて渡す（本文は暗号化済み、置換情報は平文）
        contentMetadata: { ...envelope.contentMetadata, ...baseContentMetadata },
        chunks: envelope.chunks,
        e2ee: true,
        ...relatedOpt,
      } as const;
      try {
        return await client.base.talk.sendMessage(request);
      } catch (error) {
        // DM の先頭 5 要素は相手用、以降は自分の別端末用。サイズ拒否が確定した
        // 場合だけ相手用で一度再試行する。タイムアウトなど結果不明のときは再送しない。
        const tupleSize = 5;
        if (
          !chatMid.startsWith("u") ||
          request.chunks.length <= tupleSize ||
          request.chunks.length % tupleSize !== 0 ||
          !String(error).includes("E2EE_INVALID_PROTOCOL invalid chunk size")
        ) {
          throw error;
        }
        return client.base.talk.sendMessage({
          ...request,
          chunks: request.chunks.slice(0, tupleSize),
        });
      }
    };

    const finish = async (sent: unknown, e2ee: boolean): Promise<SendResult> => {
      invalidateMessageBoxesCache(accountId);
      invalidateBoxCursorCache(accountId, chatMid);
      chatsCache.delete(accountId);
      // plain 送信時 text が thrift 戻りに無いことがあるので補完
      if (sent && typeof sent === "object") {
        const raw = sent as Record<string, unknown>;
        if (raw.text == null && text) raw.text = text;
        if (relatedMessageId && !raw.relatedMessageId) raw.relatedMessageId = relatedMessageId;
      }
      const remembered = await rememberSentRaw(accountId, chatMid, myMid, sent);
      log.info(
        { accountId, chatMid, e2ee, relatedMessageId },
        e2ee ? "message sent" : "message sent (plain)",
      );
      return { message: remembered, e2ee };
    };

    if (skipE2ee) {
      // fail-closed: 明示の allowPlain なしに平文では送らない。
      if (!opts.allowPlain) {
        throw new PlainSendConfirmRequiredError(plainReason ?? "peer-no-e2ee");
      }
      const sent = await client.base.talk.sendMessage({
        to: chatMid,
        text,
        ...(Object.keys(baseContentMetadata).length > 0
          ? { contentMetadata: baseContentMetadata }
          : {}),
        e2ee: false,
        ...relatedOpt,
      });
      return await finish(sent, false);
    }

    try {
      const sent = await tryE2eeSend();
      return await finish(sent, true);
    } catch (err) {
      // TOFU ピンと違うか不正な相手公開鍵では送信を止める。平文フォールバック・
      // 送信者鍵ローテート・グループ鍵再作成のいずれへも落とさない。
      // ユーザーが新鍵を確認してから再送信する (H2)。
      if (isPeerKeyBlockedError(err)) throw err;
      let errMsg = err instanceof Error ? err.message : String(err);
      markNoE2eePeer(accountId, chatMid, err);

      if (isSenderKeyError(err)) {
        log.warn(
          { accountId, chatMid, errMsg },
          "invalid sender key — rotating E2EE sender key and retrying",
        );
        try {
          const status = await ensureValidE2EEIdentity(client, {
            forceNewSenderKey: true,
          });
          log.info({ accountId, ...status }, "E2EE sender key rotated");
          const sent = await tryE2eeSend();
          return await finish(sent, true);
        } catch (retryErr) {
          log.warn(
            {
              accountId,
              chatMid,
              retryErr: retryErr instanceof Error ? retryErr.message : String(retryErr),
            },
            "e2ee send after sender-key rotate failed",
          );
          err = retryErr;
          errMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
          markNoE2eePeer(accountId, chatMid, retryErr);
        }
      }

      if (
        (isGroupKeyRecreateError(err) || isMissingGroupKeyError(err)) &&
        (chatMid.startsWith("c") || chatMid.startsWith("r"))
      ) {
        log.warn(
          { accountId, chatMid, errMsg },
          "old/missing group key — recreating E2EE group shared key and retrying",
        );
        try {
          await recreateE2EEGroupKey(client, chatMid);
          groupKeyWarm.delete(e2eeKey);
          groupKeyWarmFailed.delete(e2eeKey);
          const sent = await tryE2eeSend();
          return await finish(sent, true);
        } catch (retryErr) {
          log.warn(
            {
              accountId,
              chatMid,
              retryErr: retryErr instanceof Error ? retryErr.message : String(retryErr),
            },
            "e2ee send after group-key recreate failed",
          );
          err = retryErr;
          errMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
        }
      }

      const finalMsg = err instanceof Error ? err.message : String(err);
      markNoE2eePeer(accountId, chatMid, err);
      // 送信者鍵ローテート後の再送で鍵変更・不正な鍵を検出した場合も、平文には落とさない。
      if (isPeerKeyBlockedError(err)) throw err;
      // 暗号化段で失敗した場合は未送信が確定しているため、エラー種別を問わず
      // （タイムアウト含む）平文フォールバックへ進む。送信 RPC 段の失敗は
      // 従来どおり E2EE 系エラーだけをフォールバック対象にする（タイムアウトは
      // 結果不明として throw し、呼び出し側が deliveryStatus=unknown で扱う）。
      if (encryptCompleted && !isE2EESendError(err) && !isSenderKeyError(err)) {
        throw err;
      }

      // グループ鍵再作成が必要なのに失敗した場合は plain に落とさない（暗号化ポリシー）
      if (isGroupKeyRecreateError(err) || isMissingGroupKeyError(err)) {
        throw err;
      }

      // fail-closed: 明示の allowPlain なしに平文では送らない。
      if (!opts.allowPlain) {
        throw new PlainSendConfirmRequiredError("encrypt-failed");
      }

      log.warn({ accountId, chatMid, errMsg: finalMsg }, "e2ee send failed, retrying without e2ee");
      try {
        const sent = await client.base.talk.sendMessage({
          to: chatMid,
          text,
          ...(Object.keys(baseContentMetadata).length > 0
            ? { contentMetadata: baseContentMetadata }
            : {}),
          e2ee: false,
          ...relatedOpt,
        });
        return await finish(sent, false);
      } catch (plainErr) {
        log.error({ accountId, chatMid, plainErr, errMsg: finalMsg }, "plain send also failed");
        throw plainErr;
      }
    }
  });
}
