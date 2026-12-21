/**
 * lineService/send.ts — 送信系。
 * テキスト/メディア/スタンプ/emoji の送信、unsend/edit、reaction、combination sticker。
 */

import type { Message } from "@vyline/types";
import { canUnsendMessage } from "@vyline/types";
import { runTalkFetchUrgent, runSendRpc } from "../../line/clientManager.js";
import {
  ensureValidE2EEIdentity,
  recreateE2EEGroupKey,
  encryptLetterSealingMessage,
  LETTER_SEALING_CONTENT_TYPE,
} from "@vyline/protocol";
import {
  upsertMessages,
  markMessageRevoked,
  findStoredMessageById,
} from "../../storage/chatStore.js";
import { writeMediaStorage } from "../../storage/mediaStorage.js";
import { assertChatUnlocked, log, requireClient, resolveMyMid, withTimeout } from "./runtime.js";
import { TtlCache } from "./cache.js";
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
  isPeerKeyChangedError,
  isRetryPlainError,
  isSenderKeyError,
  markNoE2eePeer,
  noE2eePeers,
  PlainSendConfirmRequiredError,
  type PlainSendReason,
} from "./e2ee.js";
import { chatsCache, invalidateBoxCursorCache, invalidateMessageBoxesCache } from "./chatCache.js";
import { fetchPremiumStatus } from "./contacts.js";
import { fetchMessagesInner, logMessageAsync, mapDecodedRawToMessage } from "./messages.js";
import { getBlockedContactIdsForSend } from "./groups.js";

type CombinationStickerLayoutInfo = {
  width: number;
  height: number;
  rotation: number;
  x: number;
  y: number;
};

type CombinationStickerStickerInfo = {
  stickerId: number;
  productId: number;
  stickerHash: string;
  stickerOptions: string;
  stickerVersion: number;
};

type CombinationStickerLayout = {
  layoutInfo: CombinationStickerLayoutInfo;
  stickerInfo: CombinationStickerStickerInfo;
};

type CombinationStickerMetadata = {
  version: number;
  canvasWidth: number;
  canvasHeight: number;
  stickerLayouts: CombinationStickerLayout[];
};

type CombinationStickerStickerData = {
  packageId: string;
  stickerId: string;
  version: number;
};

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
export type SendResult = { message: Message | null; e2ee: boolean };

async function rememberSentRaw(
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
const SEND_BLOCKED_CHECK_TIMEOUT_MS = Number(process.env.VYLINE_SEND_BLOCKED_TIMEOUT_MS ?? 2_000);

/**
 * メッセージ送信 (Letter Sealing E2EE 対応)。
 *
 * @vyline/protocol の encryptLetterSealingMessage で自前に暗号化した chunks を
 * 直接 sendMessage に渡す (プロトコルスタック標準の「e2ee:true を渡して内部で再帰的に
 * encrypt-then-resend する」実装には依存しない)。失敗した場合は sender key
 * ローテート → プレーンテキストの順にフォールバックする。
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
      return client.base.talk.sendMessage({
        to: chatMid,
        contentType: "NONE",
        // REPLACE（絵文字）等のメタデータを E2EE エンベロープと併せて渡す（本文は暗号化済み、置換情報は平文）
        contentMetadata: { ...envelope.contentMetadata, ...baseContentMetadata },
        chunks: envelope.chunks,
        e2ee: true,
        ...relatedOpt,
      });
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
      // TOFU ピンと違う相手公開鍵では送信を止める。平文フォールバック・
      // 送信者鍵ローテート・グループ鍵再作成のいずれへも落とさない。
      // ユーザーが新鍵を確認してから再送信する (H2)。
      if (isPeerKeyChangedError(err)) throw err;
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
      // 送信者鍵ローテート後の再送で鍵変更を検出した場合も、平文には落とさない。
      if (isPeerKeyChangedError(err)) throw err;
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

type MediaSendType = "image" | "video" | "audio" | "file" | "gif";

type MediaBatchItem = {
  dataBase64: string;
  mimeType?: string;
  filename?: string;
  mediaType?: MediaSendType;
};

/** スクショ／画像など E2EE メディア送信 */
/** メディア送信は E2EE 鍵整備 + OBS アップロード + プレビューで時間がかかるため通常より長め */
const MEDIA_SEND_TIMEOUT_MS = 90_000;

const MEDIA_FLOW_REQSEQ = 1;

const MEDIA_FLOW_CACHE_MAX_SIZE = 512;

/** determineMediaMessageFlow の結果。TTL はサーバー指定値（60s–6h に clamp）をエントリごとに持つ */
const mediaFlowCache = new TtlCache<Record<string, number>>({
  ttlMs: null,
  maxSize: MEDIA_FLOW_CACHE_MAX_SIZE,
});

function mediaContentTypeNumber(mediaType: MediaSendType): number {
  if (mediaType === "video") return 2;
  if (mediaType === "audio") return 3;
  if (mediaType === "file") return 14;
  return 1;
}

async function determinePlainMediaFlow(
  client: ReturnType<typeof requireClient>,
  accountId: string,
  chatMid: string,
  mediaTypes: MediaSendType[],
): Promise<boolean> {
  const key = `${accountId}:${chatMid}`;
  let flowMap = mediaFlowCache.get(key);
  if (!flowMap) {
    try {
      const res = await client.base.talk.determineMediaMessageFlow({
        request: { chatMid },
      });
      flowMap = Object.fromEntries(
        Object.entries(res.flowMap ?? {}).map(([key, value]) => [String(key), Number(value)]),
      );
      const ttl =
        typeof res.cacheTtlMillis === "bigint"
          ? Number(res.cacheTtlMillis)
          : Number(res.cacheTtlMillis ?? 0);
      mediaFlowCache.set(key, flowMap, {
        ttlMs: Math.max(60_000, Math.min(ttl || 0, 6 * 60 * 60 * 1000)),
      });
      log.info({ accountId, chatMid, flowMap }, "media message flow determined");
    } catch (err) {
      log.warn(
        { accountId, chatMid, err: err instanceof Error ? err.message : String(err) },
        "determineMediaMessageFlow failed",
      );
      return false;
    }
  }
  return mediaTypes.every(
    (type) => flowMap[String(mediaContentTypeNumber(type))] === MEDIA_FLOW_REQSEQ,
  );
}

export async function sendMedia(
  accountId: string,
  chatMid: string,
  dataBase64: string,
  opts?: {
    mimeType?: string;
    filename?: string;
    mediaType?: MediaSendType;
    /** 平文フォールバックの明示許可。なしの場合は確認要求エラーを投げる (fail-closed)。 */
    allowPlain?: boolean;
  },
): Promise<{ e2ee: boolean }> {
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
      let plainReason: PlainSendReason | undefined;
      let plainMode =
        noE2eePeers.has(e2eeKey) ||
        (await determinePlainMediaFlow(client, accountId, chatMid, [mediaType]));
      if (noE2eePeers.has(e2eeKey)) {
        plainReason = "peer-no-e2ee";
      } else if (plainMode) {
        // flow=1 はサーバー指示の平文経路
        plainReason = "server-disabled";
      }

      // グループは既存の共有鍵があれば E2EE、無ければ plain（uploadObjTalk）で送る。
      // 鍵が無いのに勝手に新規登録すると本家クライアントと不整合になり画像が見えなくなるため、
      // 新規 register はしない（テキストは plain フォールバックで問題ない）
      if ((chatMid.startsWith("c") || chatMid.startsWith("r")) && !plainMode) {
        try {
          await ensureGroupE2EEKey(client, accountId, chatMid);
          if (groupKeyWarmFailed.has(e2eeKey)) {
            groupKeyWarmFailed.delete(e2eeKey);
            await ensureGroupKeyReadyForSend(client, accountId, chatMid);
          }
        } catch (err) {
          log.warn(
            { accountId, chatMid, err: err instanceof Error ? err.message : String(err) },
            "group E2EE key setup failed — sending media as plain",
          );
          plainMode = true;
          plainReason ??= "encrypt-failed";
        }
        plainMode = plainMode || noE2eePeers.has(e2eeKey);
      }
      if (plainMode && noE2eePeers.has(e2eeKey)) plainReason ??= "peer-no-e2ee";

      // fail-closed: 明示の allowPlain なしに平文では送らない。
      if (plainMode && !opts?.allowPlain) {
        throw new PlainSendConfirmRequiredError(plainReason ?? "encrypt-failed");
      }

      const tryUpload = async () => {
        await client.base.obs.uploadMediaByE2EE({
          data: blob,
          oType: mediaType,
          to: chatMid,
          filename,
        });
      };

      try {
        if (plainMode) {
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
          return { e2ee: false };
        }
        await tryUpload();
        log.info({ accountId, chatMid, mediaType, size: binary.byteLength }, "media sent");
        return { e2ee: true };
      } catch (err) {
        let errMsg = err instanceof Error ? err.message : String(err);

        if (isSenderKeyError(err)) {
          log.warn(
            { accountId, chatMid, errMsg },
            "media send: invalid sender key — rotating and retrying",
          );
          try {
            await ensureValidE2EEIdentity(client, { forceNewSenderKey: true });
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

export async function sendMediaBatch(
  accountId: string,
  chatMid: string,
  items: MediaBatchItem[],
  opts?: {
    /** 平文フォールバックの明示許可。なしの場合は確認要求エラーを投げる (fail-closed)。 */
    allowPlain?: boolean;
  },
): Promise<{ count: number; e2ee: boolean }> {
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
      let plainReason: PlainSendReason | undefined;
      let plainMode =
        noE2eePeers.has(e2eeKey) ||
        (await determinePlainMediaFlow(client, accountId, chatMid, batchMediaTypes));
      if (noE2eePeers.has(e2eeKey)) {
        plainReason = "peer-no-e2ee";
      } else if (plainMode) {
        // flow=1 はサーバー指示の平文経路
        plainReason = "server-disabled";
      }
      if ((chatMid.startsWith("c") || chatMid.startsWith("r")) && !plainMode) {
        try {
          await ensureGroupE2EEKey(client, accountId, chatMid);
          if (groupKeyWarmFailed.has(e2eeKey)) {
            groupKeyWarmFailed.delete(e2eeKey);
            await ensureGroupKeyReadyForSend(client, accountId, chatMid);
          }
        } catch (err) {
          log.warn(
            { accountId, chatMid, err: err instanceof Error ? err.message : String(err) },
            "group E2EE key setup failed — sending media batch as plain",
          );
          plainMode = true;
          plainReason ??= "encrypt-failed";
        }
        plainMode = plainMode || noE2eePeers.has(e2eeKey);
      }
      if (plainMode && noE2eePeers.has(e2eeKey)) plainReason ??= "peer-no-e2ee";

      // fail-closed: 明示の allowPlain なしに平文では送らない。
      // 複数画像は E2EE が使えても OBS reqseq の平文経路になるため multi-image。
      if ((plainMode || groupedImageBatch) && !opts?.allowPlain) {
        throw new PlainSendConfirmRequiredError(
          plainMode ? (plainReason ?? "encrypt-failed") : "multi-image",
        );
      }

      if (plainMode || groupedImageBatch) {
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
            plain: plainMode,
            reqseq: true,
            grouped: groupedImageBatch,
          },
          "media batch sent via OBS reqseq",
        );
        return { count, e2ee: false };
      }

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
          let errMsg = err instanceof Error ? err.message : String(err);

          if (isSenderKeyError(err)) {
            log.warn(
              { accountId, chatMid, errMsg },
              "media batch send: invalid sender key — rotating and retrying",
            );
            try {
              await ensureValidE2EEIdentity(client, { forceNewSenderKey: true });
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
export async function sendSticker(
  accountId: string,
  chatMid: string,
  opts?: {
    packageId?: string;
    stickerId?: string;
    isPremium?: boolean;
    /** 平文フォールバックの明示許可。なしの場合は確認要求エラーを投げる (fail-closed)。 */
    allowPlain?: boolean;
  },
): Promise<SendResult> {
  await assertChatUnlocked(accountId, chatMid);
  if (chatMid.startsWith("u")) {
    const blocked = await getBlockedContactIdsForSend(accountId, {
      timeoutMs: SEND_BLOCKED_CHECK_TIMEOUT_MS,
    });
    if (blocked.includes(chatMid)) {
      log.info({ accountId, chatMid }, "sendSticker blocked: user is blocked");
      return { message: null, e2ee: true };
    }
  }
  return runSendRpc(accountId, async () =>
    sendStickerMessage(
      accountId,
      chatMid,
      async () => {
        const packageId = String(opts?.packageId ?? "11537");
        const stickerId = String(opts?.stickerId ?? "52002734");
        // Premium sticker: STKVER=100, 所持チェック不要
        const premium = Boolean(opts?.isPremium);
        const stkver = premium ? "100" : "1";
        const contentMetadata: Record<string, string> = {
          STKPKGID: packageId,
          STKID: stickerId,
          STKVER: stkver,
          STKTXT: "[スタンプ]",
        };
        if (premium) {
          contentMetadata.STKOPT = "A";
        }
        return {
          contentMetadata,
        };
      },
      { ...(opts?.allowPlain ? { allowPlain: true } : {}) },
    ),
  );
}

type CombinationStickerInput = {
  packageId: string;
  stickerId: string;
  x?: number;
  y?: number;
  size?: number;
};

/** frontend sticker-emoji-panel の正規座標空間 (COMBO_EDITOR_SIZE) と同期 */
const COMBO_EDITOR_SPACE = 240;

function buildCombinationStickerLayouts(items: CombinationStickerInput[]): {
  metadata: CombinationStickerMetadata;
  stickers: CombinationStickerStickerData[];
} {
  const canvasWidth = 512;
  const canvasHeight = 512;
  const count = Math.max(1, items.length);

  const toLayoutInfo = (index: number): CombinationStickerLayoutInfo => {
    const item = items[index];
    if (item?.x != null && item?.y != null && item?.size != null) {
      const scale = canvasWidth / COMBO_EDITOR_SPACE;
      const size = Math.max(40, Math.min(canvasWidth, Math.round(item.size * scale)));
      return {
        width: size,
        height: size,
        rotation: 0,
        x: Math.max(0, Math.min(canvasWidth - size, Math.round(item.x * scale))),
        y: Math.max(0, Math.min(canvasHeight - size, Math.round(item.y * scale))),
      };
    }
    switch (count) {
      case 1:
        return { width: 352, height: 352, rotation: 0, x: 80, y: 80 };
      case 2:
        return {
          width: 216,
          height: 216,
          rotation: 0,
          x: index === 0 ? 40 : 256,
          y: 148,
        };
      case 3:
        return index === 0
          ? { width: 240, height: 240, rotation: 0, x: 136, y: 20 }
          : {
              width: 200,
              height: 200,
              rotation: 0,
              x: index === 1 ? 44 : 268,
              y: 248,
            };
      case 4: {
        const col = index % 2;
        const row = Math.floor(index / 2);
        return { width: 192, height: 192, rotation: 0, x: 48 + col * 224, y: 48 + row * 224 };
      }
      case 5:
        if (index < 2) {
          return { width: 176, height: 176, rotation: 0, x: 68 + index * 204, y: 56 };
        }
        return { width: 160, height: 160, rotation: 0, x: 48 + (index - 2) * 148, y: 292 };
      case 6: {
        const col = index % 3;
        const row = Math.floor(index / 3);
        return {
          width: 140,
          height: 140,
          rotation: 0,
          x: 38 + col * 158,
          y: 86 + row * 168,
        };
      }
      default: {
        const cols = count <= 8 ? 3 : 4;
        const rows = Math.ceil(count / cols);
        const cellW = Math.floor((canvasWidth - 72) / cols);
        const cellH = Math.floor((canvasHeight - 72) / rows);
        const col = index % cols;
        const row = Math.floor(index / cols);
        const size = Math.min(cellW, cellH) - 10;
        return {
          width: size,
          height: size,
          rotation: 0,
          x: 36 + col * cellW + Math.floor((cellW - size) / 2),
          y: 36 + row * cellH + Math.floor((cellH - size) / 2),
        };
      }
    }
  };

  const metadata: CombinationStickerMetadata = {
    version: 1,
    canvasWidth,
    canvasHeight,
    stickerLayouts: items.map((item, index) => ({
      layoutInfo: toLayoutInfo(index),
      stickerInfo: {
        stickerId: Number(item.stickerId),
        productId: Number(item.packageId),
        stickerHash: "",
        stickerOptions: "",
        stickerVersion: 1,
      },
    })),
  };

  return {
    metadata,
    stickers: items.map((item) => ({
      packageId: item.packageId,
      stickerId: item.stickerId,
      version: 1,
    })),
  };
}

export async function canCreateCombinationSticker(
  accountId: string,
  packageIds: string[],
): Promise<{ canCreate: boolean; usablePackageIds: string[] }> {
  const client = requireClient(accountId);
  const shop = (
    client.base as unknown as {
      shop: {
        canCreateCombinationSticker: (input: {
          request: { packageIds: string[] };
        }) => Promise<{ canCreate: boolean; usablePackageIds: string[] }>;
      };
    }
  ).shop;
  return await shop.canCreateCombinationSticker({
    request: {
      packageIds,
    },
  });
}

export async function isStickerAvailableForCombinationSticker(
  accountId: string,
  packageId: string,
): Promise<{ availableForCombinationSticker: boolean }> {
  const client = requireClient(accountId);
  const shop = (
    client.base as unknown as {
      shop: {
        isStickerAvailableForCombinationSticker: (input: {
          request: { packageId: string };
        }) => Promise<{ availableForCombinationSticker: boolean }>;
      };
    }
  ).shop;
  return await shop.isStickerAvailableForCombinationSticker({
    request: {
      packageId,
    },
  });
}

export async function createCombinationSticker(
  accountId: string,
  items: CombinationStickerInput[],
  opts?: { idOfPreviousVersionOfCombinationSticker?: string },
): Promise<{ id: string }> {
  if (items.length === 0) {
    throw new Error("at least one sticker is required");
  }
  return await runSendRpc(accountId, async () => {
    return await createCombinationStickerCore(accountId, items, opts);
  });
}

async function createCombinationStickerCore(
  accountId: string,
  items: CombinationStickerInput[],
  opts?: { idOfPreviousVersionOfCombinationSticker?: string },
): Promise<{ id: string }> {
  const client = requireClient(accountId);
  const payload = buildCombinationStickerLayouts(items);
  const shop = (
    client.base as unknown as {
      shop: {
        createCombinationSticker: (input: {
          request: typeof payload & { idOfPreviousVersionOfCombinationSticker: string };
        }) => Promise<{ id: string | number | null | undefined }>;
      };
    }
  ).shop;
  const result = await shop.createCombinationSticker({
    request: {
      ...payload,
      idOfPreviousVersionOfCombinationSticker: opts?.idOfPreviousVersionOfCombinationSticker ?? "",
    },
  });
  return { id: String(result?.id ?? "") };
}

async function sendStickerMessage(
  accountId: string,
  chatMid: string,
  build: (
    client: ReturnType<typeof requireClient>,
    myMid: string,
  ) => Promise<{
    contentMetadata: Record<string, string>;
  }>,
  opts?: { allowPlain?: boolean },
): Promise<SendResult> {
  const client = requireClient(accountId);
  const e2eeKey = e2eeChatCacheKey(accountId, chatMid);
  const myMid = await resolveMyMid(client, accountId);
  const built = await build(client, myMid);

  const sendPlain = async () =>
    client.base.talk.sendMessage({
      to: chatMid,
      contentType: "STICKER",
      contentMetadata: built.contentMetadata,
      e2ee: false,
    });

  let sent: unknown;
  let e2ee: boolean;
  if (noE2eePeers.has(e2eeKey)) {
    // fail-closed: 明示の allowPlain なしに平文では送らない。
    if (!opts?.allowPlain) {
      throw new PlainSendConfirmRequiredError("peer-no-e2ee");
    }
    sent = await sendPlain();
    e2ee = false;
  } else {
    try {
      await ensureE2EEIdentityCached(client, accountId);
      const envelope = await encryptLetterSealingMessage(client, {
        to: chatMid,
        from: myMid,
        contentType: 7, // STICKER
        payload: {},
      });
      sent = await client.base.talk.sendMessage({
        to: chatMid,
        contentType: "STICKER",
        contentMetadata: { ...built.contentMetadata, ...envelope.contentMetadata },
        chunks: envelope.chunks,
        e2ee: true,
      });
      e2ee = true;
    } catch (err) {
      // TOFU ピンと違う相手公開鍵では送信を止める。平文フォールバックへは落とさない。
      if (isPeerKeyChangedError(err)) throw err;
      const errMsg = err instanceof Error ? err.message : String(err);
      markNoE2eePeer(accountId, chatMid, err);
      // fail-closed: 明示の allowPlain なしに平文では送らない。
      if (!opts?.allowPlain) {
        throw new PlainSendConfirmRequiredError("encrypt-failed");
      }
      log.warn({ accountId, chatMid, errMsg }, "e2ee sticker send failed, trying plain");
      sent = await sendPlain();
      e2ee = false;
    }
  }

  invalidateMessageBoxesCache(accountId);
  invalidateBoxCursorCache(accountId, chatMid);
  if (sent && typeof sent === "object") {
    const raw = sent as Record<string, unknown>;
    const meta = (raw.contentMetadata ?? {}) as Record<string, string>;
    raw.contentMetadata = { ...built.contentMetadata, ...meta };
    raw.contentType = raw.contentType ?? "STICKER";
  }
  const remembered = await rememberSentRaw(accountId, chatMid, myMid, sent);
  return { message: remembered, e2ee };
}

export async function sendCombinationSticker(
  accountId: string,
  chatMid: string,
  items: CombinationStickerInput[],
  opts?: {
    idOfPreviousVersionOfCombinationSticker?: string;
    /** 平文フォールバックの明示許可。なしの場合は確認要求エラーを投げる (fail-closed)。 */
    allowPlain?: boolean;
  },
): Promise<SendResult> {
  await assertChatUnlocked(accountId, chatMid);
  if (chatMid.startsWith("u")) {
    const blocked = await getBlockedContactIdsForSend(accountId, {
      timeoutMs: SEND_BLOCKED_CHECK_TIMEOUT_MS,
    });
    if (blocked.includes(chatMid)) {
      log.info({ accountId, chatMid }, "sendCombinationSticker blocked: user is blocked");
      return { message: null, e2ee: true };
    }
  }
  if (!items.length) {
    throw new Error("at least one sticker is required");
  }
  return runSendRpc(accountId, async () => {
    const created = await createCombinationStickerCore(accountId, items, opts);
    const { message: remembered, e2ee } = await sendStickerMessage(
      accountId,
      chatMid,
      async () => ({
        contentMetadata: { CSSTKID: created.id },
      }),
      { ...(opts?.allowPlain ? { allowPlain: true } : {}) },
    );
    const sentMeta = (remembered?.contentMetadata ?? null) as Record<string, unknown> | null;
    log.info(
      {
        accountId,
        chatMid,
        combinationStickerId: created.id,
        count: items.length,
        sentMetaKeys: sentMeta ? Object.keys(sentMeta) : null,
        sentMetaHasCsstk: typeof sentMeta?.CSSTKID === "string" && sentMeta.CSSTKID.length > 0,
      },
      "combination sticker sent",
    );
    return { message: remembered, e2ee };
  });
}

/** LINE 絵文字 (sticon) 送信 */
export async function sendLineEmoji(
  accountId: string,
  chatMid: string,
  opts: {
    packageId: string;
    sticonId: string;
    /** 平文フォールバックの明示許可。なしの場合は確認要求エラーを投げる (fail-closed)。 */
    allowPlain?: boolean;
  },
): Promise<{ e2ee: boolean }> {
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

    const e2eeKey = e2eeChatCacheKey(accountId, chatMid);
    // 既知の非 E2EE 相手は暗号化を試みず確認要求へ（fail-closed）。
    if (noE2eePeers.has(e2eeKey) && !opts.allowPlain) {
      throw new PlainSendConfirmRequiredError("peer-no-e2ee");
    }

    let e2ee: boolean;
    try {
      await ensureE2EEIdentityCached(client, accountId);
      const envelope = await encryptLetterSealingMessage(client, {
        to: chatMid,
        from: myMid,
        contentType: LETTER_SEALING_CONTENT_TYPE.TEXT,
        payload: { text },
      });
      await client.base.talk.sendMessage({
        to: chatMid,
        contentType: "NONE",
        text,
        contentMetadata: { ...contentMetadata, ...envelope.contentMetadata },
        chunks: envelope.chunks,
        e2ee: true,
      });
      e2ee = true;
    } catch (err) {
      // TOFU ピンと違う相手公開鍵では送信を止める。平文フォールバックへは落とさない。
      if (isPeerKeyChangedError(err)) throw err;
      const errMsg = err instanceof Error ? err.message : String(err);
      // fail-closed: 明示の allowPlain なしに平文では送らない。
      if (!opts.allowPlain) {
        throw new PlainSendConfirmRequiredError("encrypt-failed");
      }
      log.warn({ accountId, chatMid, errMsg }, "e2ee emoji send failed, trying plain");
      await client.base.talk.sendMessage({
        to: chatMid,
        text,
        contentMetadata,
        e2ee: false,
      });
      e2ee = false;
    }
    log.info(
      { accountId, chatMid, packageId: opts.packageId, sticonId: opts.sticonId },
      "line emoji sent",
    );
    return { e2ee };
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
