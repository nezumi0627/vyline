/**
 * lineService/send/media.ts — 送信系: メディア送信。
 *
 * lineService/send.ts から挙動を変えずに切り出したもの。
 */

import { runSendRpc } from "../../../line/clientManager.js";
import {
  ensureValidE2EEIdentity,
  invalidateSelfKeyCache,
  recreateE2EEGroupKey,
} from "@vyline-dev/protocol";
import { writeMediaStorage } from "../../../storage/mediaStorage.js";
import { assertChatUnlocked, log, requireClient, resolveMyMid } from "../runtime.js";
import {
  e2eeChatCacheKey,
  ensureE2EEIdentityCached,
  ensureGroupE2EEKey,
  ensureGroupKeyReadyForSend,
  groupKeyWarm,
  groupKeyWarmFailed,
  isGroupKeyRecreateError,
  isMissingGroupKeyError,
  isPeerKeyBlockedError,
  isSenderKeyError,
  isNoSelfKeyError,
  isNotSupportE2EEError,
  resolveNoE2eePeer,
  noE2eePeers,
  type AllowPlain,
  assertPlainAllowed,
  type PlainSendReason,
} from "../e2ee.js";
import { getBlockedContactIdsForSend } from "../groups.js";
import { SEND_BLOCKED_CHECK_TIMEOUT_MS } from "./shared.js";
import { MEDIA_SEND_TIMEOUT_MS, determinePlainMediaFlow } from "./mediaFlow.js";
import type { MediaSendType } from "./mediaFlow.js";

export async function sendMedia(
  accountId: string,
  chatMid: string,
  dataBase64: string,
  opts?: {
    mimeType?: string;
    filename?: string;
    mediaType?: MediaSendType;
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
      log.info({ accountId, chatMid }, "sendMedia blocked: user is blocked");
      return { e2ee: true };
    }
  }
  return runSendRpc(
    accountId,
    async () => {
      const client = requireClient(accountId);
      const e2eeKey = e2eeChatCacheKey(accountId, chatMid);
      await resolveMyMid(client, accountId);
      // テキスト送信と同じキャッシュ版を使い、送信ごとの E2EE 鍵再取得を避ける
      try {
        await ensureE2EEIdentityCached(client, accountId);
      } catch (err) {
        log.warn({ accountId, err }, "E2EE ensure before media send failed");
      }

      const mime = opts?.mimeType ?? "image/png";
      const mediaType: MediaSendType =
        opts?.mediaType ??
        (mime.startsWith("video/")
          ? "video"
          : mime.startsWith("audio/")
            ? "audio"
            : mime === "image/gif"
              ? "gif"
              : mime.startsWith("image/")
                ? "image"
                : "file");

      const binary = Uint8Array.from(atob(dataBase64), (c) => c.charCodeAt(0));
      const blob = new Blob([binary], { type: mime });
      const filename =
        opts?.filename ??
        (mediaType === "image" || mediaType === "gif"
          ? `screenshot.${mime.includes("jpeg") ? "jpg" : "png"}`
          : "file.bin");

      // Desktop 準拠: REFRESH_MEDIA_FLOW を待たず、送信前にメディア flow を確認する。
      // flow=1 は OBS /r/talk/m/reqseq でサーバー側に message を作らせる。
      let plainReason: PlainSendReason | undefined = noE2eePeers.get(e2eeKey);
      if (
        !plainReason &&
        (await determinePlainMediaFlow(client, accountId, chatMid, [mediaType]))
      ) {
        // flow=1 はサーバー指示の平文経路
        plainReason = "server-disabled";
      }

      // グループは既存の共有鍵があれば E2EE、無ければ plain（uploadObjTalk）で送る。
      // 鍵が無いのに勝手に新規登録すると本家クライアントと不整合になり画像が見えなくなるため、
      // 新規 register はしない（テキストは plain フォールバックで問題ない）
      if ((chatMid.startsWith("c") || chatMid.startsWith("r")) && !plainReason) {
        try {
          await ensureGroupE2EEKey(client, accountId, chatMid);
          if (groupKeyWarmFailed.has(e2eeKey)) {
            groupKeyWarmFailed.delete(e2eeKey);
            await ensureGroupKeyReadyForSend(client, accountId, chatMid);
          }
        } catch (err) {
          // 不正な相手公開鍵では送信を止める。平文フォールバックへは落とさない。
          if (isPeerKeyBlockedError(err)) throw err;
          log.warn(
            { accountId, chatMid, err: err instanceof Error ? err.message : String(err) },
            "group E2EE key setup failed",
          );
          plainReason = "encrypt-failed";
        }
        plainReason = noE2eePeers.get(e2eeKey) ?? plainReason;
      }

      const sendPlain = async (reason: PlainSendReason) => {
        await assertPlainAllowed(client, chatMid, reason, opts?.allowPlain);
        // 平文チャットは E2EE メディアメッセージではなく raw OBS upload で送る。
        // uploadObjTalk が talk 側のメッセージ作成まで面倒を見るため、sendMessage は呼ばない。
        const { objId, objHash } = await client.base.obs.uploadObjTalk(
          chatMid,
          mediaType,
          blob,
          undefined,
          filename,
        );
        // uploadObjTalk の成功後に、送信元バイト列を永続保存する。
        // OBS の保持期限や 404 に依存せず、自分が送ったメディアを再表示できるようにする。
        await writeMediaStorage(accountId, chatMid, objId, binary, mime);
        log.info(
          {
            accountId,
            chatMid,
            mediaType,
            size: binary.byteLength,
            plain: true,
            objId,
            objHash,
          },
          "media sent",
        );
        // x-obs-oid は生成されたメッセージの ID と一致する。
        return { e2ee: false, messageId: objId };
      };
      if (plainReason) return await sendPlain(plainReason);

      const tryUpload = async () => {
        await client.base.obs.uploadMediaByE2EE({
          data: blob,
          oType: mediaType,
          to: chatMid,
          filename,
        });
      };

      try {
        await tryUpload();
        log.info({ accountId, chatMid, mediaType, size: binary.byteLength }, "media sent");
        return { e2ee: true };
      } catch (err) {
        // 暗号化できないと分かった。メッセージはまだ作られていない。
        const unsupported = await resolveNoE2eePeer(client, accountId, chatMid, err);
        if (unsupported || isNotSupportE2EEError(err) || isNoSelfKeyError(err)) {
          return await sendPlain(unsupported ?? "encrypt-failed");
        }
        let errMsg = err instanceof Error ? err.message : String(err);

        if (isSenderKeyError(err)) {
          log.warn(
            { accountId, chatMid, errMsg },
            "media send: invalid sender key — rotating and retrying",
          );
          try {
            await ensureValidE2EEIdentity(client, { forceNewSenderKey: true });
            invalidateSelfKeyCache(client);
            await tryUpload();
            log.info(
              { accountId, chatMid, mediaType, size: binary.byteLength, rotated: true },
              "media sent",
            );
            return { e2ee: true };
          } catch (retryErr) {
            err = retryErr;
            errMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
          }
        }

        if (
          (isGroupKeyRecreateError(err) || isMissingGroupKeyError(err)) &&
          (chatMid.startsWith("c") || chatMid.startsWith("r"))
        ) {
          log.warn(
            { accountId, chatMid, errMsg },
            "media send: old/missing group key — recreating and retrying",
          );
          try {
            await recreateE2EEGroupKey(client, chatMid);
            groupKeyWarm.delete(e2eeKey);
            groupKeyWarmFailed.delete(e2eeKey);
            await tryUpload();
            log.info(
              {
                accountId,
                chatMid,
                mediaType,
                size: binary.byteLength,
                groupKeyRecreated: true,
              },
              "media sent",
            );
            return { e2ee: true };
          } catch (retryErr) {
            log.warn(
              {
                accountId,
                chatMid,
                retryErr: retryErr instanceof Error ? retryErr.message : String(retryErr),
              },
              "media send after group-key recreate failed",
            );
            throw retryErr;
          }
        }

        throw err;
      }
    },
    { timeoutMs: MEDIA_SEND_TIMEOUT_MS },
  );
}
