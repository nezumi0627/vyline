/**
 * lineService/send/mediaBatch.ts — 送信系: メディア一括送信。
 *
 * lineService/send.ts から挙動を変えずに切り出したもの。
 */

import { runTalkFetchUrgent, runSendRpc } from "../../../line/clientManager.js";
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
  markNoE2eePeer,
  noE2eePeers,
  type AllowPlain,
  assertPlainAllowed,
  type PlainSendReason,
  probeNoE2eePeer,
  resolveNoE2eePeer,
} from "../e2ee.js";
import { fetchMessagesInner } from "../messages.js";
import { getBlockedContactIdsForSend } from "../groups.js";
import { SEND_BLOCKED_CHECK_TIMEOUT_MS } from "./shared.js";
import { MEDIA_SEND_TIMEOUT_MS, determinePlainMediaFlow } from "./mediaFlow.js";
import type { MediaBatchItem, MediaSendType } from "./mediaFlow.js";

export async function sendMediaBatch(
  accountId: string,
  chatMid: string,
  items: MediaBatchItem[],
  opts?: {
    /** 平文フォールバックの明示許可。なしの場合は確認要求エラーを投げる (fail-closed)。 */
    allowPlain?: AllowPlain;
  },
): Promise<{ count: number; e2ee: boolean; messageIds?: string[] }> {
  await assertChatUnlocked(accountId, chatMid);
  if (chatMid.startsWith("u")) {
    const blocked = await getBlockedContactIdsForSend(accountId, {
      timeoutMs: SEND_BLOCKED_CHECK_TIMEOUT_MS,
    });
    if (blocked.includes(chatMid)) {
      log.info({ accountId, chatMid }, "sendMediaBatch blocked: user is blocked");
      return { count: 0, e2ee: true };
    }
  }

  return runSendRpc(
    accountId,
    async () => {
      const client = requireClient(accountId);
      const e2eeKey = e2eeChatCacheKey(accountId, chatMid);
      await resolveMyMid(client, accountId);
      try {
        await ensureE2EEIdentityCached(client, accountId);
      } catch (err) {
        log.warn({ accountId, err }, "E2EE ensure before media batch send failed");
      }

      const batchMediaTypes = items.map((item) => {
        const mime = item.mimeType ?? "image/png";
        return (
          item.mediaType ??
          (mime.startsWith("video/")
            ? "video"
            : mime.startsWith("audio/")
              ? "audio"
              : mime === "image/gif"
                ? "gif"
                : mime.startsWith("image/")
                  ? "image"
                  : "file")
        );
      });
      const groupedImageBatch =
        items.length > 1 && batchMediaTypes.every((type) => type === "image" || type === "gif");
      let plainReason: PlainSendReason | undefined = noE2eePeers.get(e2eeKey);
      if (
        !plainReason &&
        (await determinePlainMediaFlow(client, accountId, chatMid, batchMediaTypes))
      ) {
        // flow=1 はサーバー指示の平文経路
        plainReason = "server-disabled";
      }
      // 複数画像は暗号化を試さないので、相手が非対応かをここで確かめる。
      plainReason ??= await probeNoE2eePeer(client, accountId, chatMid);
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

      // 複数画像は E2EE が使えても OBS reqseq の平文経路になる。
      if (groupedImageBatch) plainReason ??= "multi-image";

      const sendPlain = async (reason: PlainSendReason) => {
        await assertPlainAllowed(client, chatMid, reason, opts?.allowPlain);
        // Desktop/iOS 準拠: 複数画像は OBS /r/talk/m/reqseq へ順次アップロードし、
        // 1 枚目の応答で発行された GID を X-Talk-Meta で 2 枚目以降へ引き継ぐ。
        // 画像以外の plain media batch は従来どおり連番 reqseq のみで送る。
        // thrift sendMessage を併用すると flow=1 チャットでは履歴に載らないため
        // 失敗時のフォールバック送信も行わない（二重送信になる）。
        const uploaded = await client.base.obs.uploadObjTalkBatch(
          chatMid,
          items.map((item, idx) => ({
            type: (batchMediaTypes[idx] ?? "image") as Parameters<
              typeof client.base.obs.uploadObjTalk
            >[1],
            data: new Blob([Uint8Array.from(atob(item.dataBase64), (c) => c.charCodeAt(0))], {
              type: item.mimeType ?? "image/png",
            }),
            filename:
              item.filename ??
              ((item.mediaType ?? "image") === "image" ? "screenshot.png" : "file.bin"),
          })),
        );

        // OBS 201 だけでは LINE 履歴への生成を保証できない。
        // x-obs-oid (objId) が実際の LINE メッセージ ID として履歴に現れたものだけ
        // 成功扱いにする。reqseq に必要な header が欠けた場合の false positive を防ぐ。
        const uploadedIds = uploaded.flatMap((result) =>
          result && !("error" in result) && result.objId ? [result.objId] : [],
        );
        const confirmedIds = new Set<string>();
        for (let attempt = 0; attempt < 5 && confirmedIds.size < uploadedIds.length; attempt++) {
          try {
            // messageBox の lastDeliveredMessageId は送信直後に数秒遅れることがあるため、
            // delta 用の合成カーソルで「現在時刻まで」を直接読む。
            const history = await runTalkFetchUrgent(accountId, () =>
              fetchMessagesInner(accountId, chatMid, Math.max(30, uploadedIds.length * 4), {
                lite: true,
                delta: true,
                deltaAfterId: uploadedIds[0] ?? "0",
              }),
            );
            const historyIds = new Set(history.map((message) => message.id));
            for (const id of uploadedIds) {
              if (historyIds.has(id)) confirmedIds.add(id);
            }
          } catch (err) {
            log.warn(
              {
                accountId,
                chatMid,
                attempt: attempt + 1,
                err: err instanceof Error ? err.message : String(err),
              },
              "media batch history verification failed",
            );
          }

          if (confirmedIds.size < uploadedIds.length && attempt < 4) {
            await new Promise<void>((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
          }
        }

        let count = 0;
        for (let i = 0; i < uploaded.length; i++) {
          const result = uploaded[i];
          if (!result || "error" in result) {
            log.warn(
              {
                accountId,
                chatMid,
                index: i,
                err: result && "error" in result ? String(result.error) : "no result",
              },
              "media batch item failed (partial success kept)",
            );
            continue;
          }

          if (!confirmedIds.has(result.objId)) {
            log.warn(
              {
                accountId,
                chatMid,
                index: i,
                objId: result.objId,
              },
              "media batch item was accepted by OBS but not confirmed in LINE history",
            );
            continue;
          }

          count++;
          const binary = Uint8Array.from(atob(items[i]!.dataBase64), (c) => c.charCodeAt(0));
          await writeMediaStorage(
            accountId,
            chatMid,
            result.objId,
            binary,
            items[i]!.mimeType ?? "image/png",
          );
        }
        log.info(
          {
            accountId,
            chatMid,
            count,
            total: items.length,
            batch: true,
            plainReason: reason,
            reqseq: true,
            grouped: groupedImageBatch,
          },
          "media batch sent via OBS reqseq",
        );
        return { count, e2ee: false, messageIds: uploadedIds };
      };
      if (plainReason) return await sendPlain(plainReason);

      let count = 0;
      let previousMessageId: string | undefined;
      for (const item of items) {
        const mime = item.mimeType ?? "image/png";
        const mediaType: MediaSendType =
          item.mediaType ??
          (mime.startsWith("video/")
            ? "video"
            : mime.startsWith("audio/")
              ? "audio"
              : mime === "image/gif"
                ? "gif"
                : mime.startsWith("image/")
                  ? "image"
                  : "file");
        const binary = Uint8Array.from(atob(item.dataBase64), (c) => c.charCodeAt(0));
        const blob = new Blob([binary], { type: mime });
        const filename =
          item.filename ??
          (mediaType === "image" || mediaType === "gif"
            ? `screenshot.${mime.includes("jpeg") ? "jpg" : "png"}`
            : "file.bin");

        const tryUpload = async () => {
          const message = await client.base.obs.uploadMediaByE2EE({
            data: blob,
            oType: mediaType,
            to: chatMid,
            filename,
            ...(previousMessageId
              ? {
                  relatedMessageId: previousMessageId,
                  messageRelationType: "SUBORDINATE",
                }
              : {}),
          });
          previousMessageId = message.id;
          return message;
        };

        try {
          const message = await tryUpload();
          log.info(
            {
              accountId,
              chatMid,
              mediaType,
              size: binary.byteLength,
              batch: true,
              messageId: message.id,
              relatedMessageId: message.relatedMessageId,
              messageRelationType: message.messageRelationType,
            },
            "media batch item sent",
          );
          count++;
        } catch (err) {
          // まだ 1 件も送っておらず、暗号化できないと分かった。
          const unsupported = await resolveNoE2eePeer(client, accountId, chatMid, err);
          if (count === 0 && (unsupported || isNotSupportE2EEError(err) || isNoSelfKeyError(err))) {
            return await sendPlain(unsupported ?? "encrypt-failed");
          }
          let errMsg = err instanceof Error ? err.message : String(err);

          if (isSenderKeyError(err)) {
            log.warn(
              { accountId, chatMid, errMsg },
              "media batch send: invalid sender key — rotating and retrying",
            );
            try {
              await ensureValidE2EEIdentity(client, { forceNewSenderKey: true });
              invalidateSelfKeyCache(client);
              const message = await tryUpload();
              previousMessageId = message.id;
              count++;
              continue;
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
              "media batch send: old/missing group key — recreating and retrying",
            );
            try {
              await recreateE2EEGroupKey(client, chatMid);
              groupKeyWarm.delete(e2eeKey);
              groupKeyWarmFailed.delete(e2eeKey);
              const message = await tryUpload();
              previousMessageId = message.id;
              count++;
              continue;
            } catch (retryErr) {
              log.warn(
                {
                  accountId,
                  chatMid,
                  retryErr: retryErr instanceof Error ? retryErr.message : String(retryErr),
                },
                "media batch send after group-key recreate failed",
              );
              throw retryErr;
            }
          }

          markNoE2eePeer(accountId, chatMid, err);
          // 部分成功をエラーメッセージに含める（リトライ時の二重送信防止のヒント）
          throw new Error(`media send failed after ${count} items: ${errMsg}`);
        }
      }

      return { count, e2ee: true };
    },
    {
      timeoutMs: Math.min(
        300_000,
        Math.max(MEDIA_SEND_TIMEOUT_MS, MEDIA_SEND_TIMEOUT_MS * items.length),
      ),
    },
  );
}

/** スタンプ送信（所持パック / Premium）。E2EE 非対応相手は最初から plain */
