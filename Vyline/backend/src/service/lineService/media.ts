/**
 * lineService/media.ts — メディア取得。
 * OBS/CDN ダウンロード、E2EE メディア復号、mime 推定。
 */

import { isTrustedLineMediaDownloadUrl } from "../lineMediaDownloadUrl.js";
import { type getClient, runTalkFetchUrgent } from "../../line/clientManager.js";
import {
  ensureGroupKeyById,
  groupKeyIdFromMessage,
  downloadObsMessageBytes as vylineDownloadObs,
} from "@vyline/protocol";
import { getMessages } from "../../storage/chatStore.js";
import {
  MAX_EPHEMERAL_CACHE_ENTRIES,
  deleteAccountPrefixed,
  log,
  requireClient,
  setBoundedCacheEntry,
  withTimeout,
} from "./runtime.js";
import {
  decryptE2EEMessageSafe,
  e2eeChatCacheKey,
  ensureE2EEIdentityCached,
  groupKeyWarm,
  groupKeyWarmFailed,
} from "./e2ee.js";
import { fetchMessageBoxesCached } from "./chatCache.js";

const MEDIA_TYPES = new Set(["IMAGE", "VIDEO", "AUDIO", "FILE", "1", "2", "3", "14"]);

/** 一時的な OBS / 復号失敗の連打を抑える短期バックオフ（期限切れにはしない） */
const mediaFailedAt = new Map<string, number>();

const MEDIA_FAILURE_BACKOFF_MS = 30_000;

/** OBS ダウンロードがハングしないよう打ち切る（30s 固まり防止） */
const MEDIA_OBS_TIMEOUT_MS = Number(process.env.VYLINE_MEDIA_OBS_TIMEOUT_MS ?? 15_000);

/**
 * OBS からメッセージメディアのバイト列だけ取る。
 * プロトコルスタックの downloadMessageData は metadata.name 必須で落ちるため使わない。
 */
async function downloadObsMessageBytes(
  client: NonNullable<ReturnType<typeof getClient>>,
  messageId: string,
  preview: boolean,
  contentType: string,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const base = client.base as unknown as {
    authToken?: string;
    fetch: (url: string, init?: RequestInit) => Promise<Response>;
    request?: { systemType?: string };
  };
  if (!base.authToken) throw new Error("not authenticated");
  return await vylineDownloadObs(
    {
      authToken: base.authToken,
      systemType: base.request?.systemType ?? "",
      fetch: base.fetch.bind(base),
    },
    messageId,
    { preview, fallbackMime: guessMediaMime(contentType) },
  );
}

/**
 * メディア元メッセージを履歴から探す（最近ページに限定・短時間）。
 * 古いメディアはローカル永続ストレージ / OBS 直取得に委ねる。
 */
async function findMediaSourceMessage(
  client: NonNullable<ReturnType<typeof getClient>>,
  chatMid: string,
  messageId: string,
  box: any,
): Promise<any | null> {
  let endId: bigint;
  try {
    endId = BigInt(messageId) + 1n;
  } catch {
    endId = BigInt(String(box?.lastDeliveredMessageId?.messageId ?? Date.now()));
  }

  let endMessageId: unknown = {
    messageId: endId,
    deliveredTime: BigInt(String(box?.lastDeliveredMessageId?.deliveredTime ?? Date.now())),
  };

  for (let page = 0; page < 5; page++) {
    const batch = (await withTimeout(
      client.base.talk.getPreviousMessagesV2WithRequest({
        request: {
          messageBoxId: (box.id as string) || chatMid,
          endMessageId: endMessageId as never,
          messagesCount: 50,
        },
      }) as Promise<unknown[]>,
      8_000,
      "findMediaSourceMessage",
    )) as unknown[];
    if (!Array.isArray(batch) || batch.length === 0) return null;

    const found = (batch as any[]).find((m) => String(m.id) === messageId);
    if (found) return found;

    const oldest = (batch as any[]).reduce((a, b) =>
      BigInt(String(a.id)) < BigInt(String(b.id)) ? a : b,
    );
    const oldestId = String(oldest.id);
    if (oldestId === messageId) return oldest;
    if (BigInt(oldestId) < BigInt(messageId)) return null;

    endMessageId = {
      messageId: BigInt(oldestId),
      deliveredTime: BigInt(String(oldest.createdTime ?? oldest.deliveredTime ?? 0)),
    };
  }
  return null;
}

/**
 * 画像/動画/音声/ファイルのバイト列を取得（OBS / E2EE）。
 * chatMid は E2EE メディア復号のために必要。
 */
/** RICH 等、OBS ではなく contentMetadata.DOWNLOAD_URL を持つメディアをタイムアウト付きで取得 */
async function downloadUrlBytes(
  url: string,
  fallbackMime = guessMediaMime("IMAGE"),
  ms = 20_000,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  let currentUrl = url;
  let res: Response | null = null;
  for (let redirectCount = 0; redirectCount <= 3; redirectCount++) {
    if (!isTrustedLineMediaDownloadUrl(currentUrl)) {
      throw new Error("blocked untrusted media download URL");
    }
    res = await withTimeout(fetch(currentUrl, { redirect: "manual" }), ms, "downloadUrlBytes");
    if (res.status < 300 || res.status >= 400) break;
    const location = res.headers.get("location");
    if (!location || redirectCount === 3) throw new Error("media download redirect rejected");
    currentUrl = new URL(location, currentUrl).toString();
    await res.body?.cancel();
  }
  if (!res) throw new Error("media download failed");
  if (!res.ok) throw new Error(`download failed: ${res.status} ${res.statusText}`);
  const maxBytes = 64 * 1024 * 1024;
  const declaredLength = Number(res.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await res.body?.cancel();
    throw new Error("download exceeds media size limit");
  }
  const reader = res.body?.getReader();
  if (!reader) throw new Error("download response has no body");
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("download exceeds media size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const contentType = res.headers.get("content-type") || fallbackMime;
  return { bytes, contentType };
}

export async function fetchMessageMedia(
  accountId: string,
  chatMid: string,
  messageId: string,
  preview = true,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const client = requireClient(accountId);

  // 失敗直後だけ短期バックオフし、恒久的な再取得不能にはしない。
  const failureKey = `${accountId}:${messageId}`;
  const failedAt = mediaFailedAt.get(failureKey);
  if (failedAt != null) {
    if (Date.now() - failedAt < MEDIA_FAILURE_BACKOFF_MS) {
      throw new Error(`media temporarily unavailable (retry later): ${messageId}`);
    }
    mediaFailedAt.delete(failureKey);
  }

  // まずローカル履歴の contentMetadata（OID/SID）で OBS を試す — Push を切らない
  try {
    const cached = await getMessages(accountId, chatMid, 300);
    const hit = cached.find((m) => m.id === messageId);
    if (hit) {
      // RICH 等: OBS ではなく DOWNLOAD_URL を直接取得（OBS を叩くとハングする）
      const meta = (hit.contentMetadata ?? {}) as Record<string, unknown>;
      const dl = typeof meta.DOWNLOAD_URL === "string" ? meta.DOWNLOAD_URL : undefined;
      if (dl) {
        try {
          return await downloadUrlBytes(dl);
        } catch (err) {
          log.debug(
            { messageId, err: err instanceof Error ? err.message : String(err) },
            "media download_url failed, falling back",
          );
        }
      }
      const ct = hit.contentType || "IMAGE";
      // 平文 keyMaterial がある E2EE メディアは envelope 復号 / 履歴 RPC を飛ばして
      // OBS 直取得 + keyMaterial 復号（自送信メッセージなど chunks 無しでも即表示）
      if (meta.keyMaterial && meta.OID && meta.SID && (hit as { to?: string }).to) {
        try {
          return await withTimeout(
            (async () => {
              const file = await client.base.obs.downloadMediaByE2EE(
                hit as unknown as Parameters<typeof client.base.obs.downloadMediaByE2EE>[0],
              );
              if (!file) throw new Error("no media");
              const ab = await file.arrayBuffer();
              return {
                bytes: new Uint8Array(ab),
                contentType: file.type || guessMediaMime(ct),
              };
            })(),
            MEDIA_OBS_TIMEOUT_MS,
            "obsE2eeFast",
          );
        } catch (err) {
          log.debug(
            { messageId, err: err instanceof Error ? err.message : String(err) },
            "media keyMaterial fast path failed, falling back",
          );
        }
      }
      if (!hit.contentMetadata || !(hit as { chunks?: unknown }).chunks) {
        try {
          return await withTimeout(
            downloadObsMessageBytes(client, messageId, preview, ct),
            MEDIA_OBS_TIMEOUT_MS,
            "obsDownload",
          );
        } catch {
          /* fall through to RPC path */
        }
      }
    }
  } catch {
    /* ignore */
  }

  return runTalkFetchUrgent(accountId, async () => {
    await ensureE2EEIdentityCached(client, accountId).catch(() => undefined);

    const boxes = await fetchMessageBoxesCached(accountId, client);
    const box = boxes.find((b: { id: string }) => b.id === chatMid);

    let endId: bigint;
    try {
      endId = BigInt(messageId) + 1n;
    } catch {
      endId = BigInt(Date.now()) * 1000n;
    }
    const boxOrSynthetic: any = box ?? {
      id: chatMid,
      lastDeliveredMessageId: {
        messageId: endId,
        deliveredTime: BigInt(Date.now()),
      },
    };

    let found: Awaited<ReturnType<typeof findMediaSourceMessage>> = null;
    try {
      found = await findMediaSourceMessage(client, chatMid, messageId, boxOrSynthetic);
    } catch (err) {
      log.debug(
        {
          chatMid,
          messageId,
          err: err instanceof Error ? err.message : String(err),
          hadBox: Boolean(box),
        },
        "findMediaSourceMessage failed, trying OBS",
      );
    }

    if (!found) {
      log.debug(
        { messageId, chatMid, hadBox: Boolean(box) },
        "media message not in history, trying OBS by id",
      );
      let fallbackCt = "IMAGE";
      try {
        const cached = await getMessages(accountId, chatMid, 200);
        const hit = cached.find((m) => m.id === messageId);
        if (hit?.contentType) fallbackCt = hit.contentType;
      } catch {
        /* ignore */
      }
      try {
        return await withTimeout(
          downloadObsMessageBytes(client, messageId, preview, fallbackCt),
          MEDIA_OBS_TIMEOUT_MS,
          "obsDownload",
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // 404 は期限切れ/削除 — 500 連打しない
        if (msg.includes("404")) {
          setBoundedCacheEntry(mediaFailedAt, failureKey, Date.now(), MAX_EPHEMERAL_CACHE_ENTRIES);
          throw new Error(`media expired or unavailable (OBS 404): ${messageId}`);
        }
        throw new Error(`message not found in history and OBS fallback failed: ${msg}`);
      }
    }

    // RICH 等: OBS ではなく DOWNLOAD_URL を直接取得（OBS を叩くとハングする）
    const foundMeta = (found.contentMetadata ?? {}) as Record<string, unknown>;
    const foundDl = typeof foundMeta.DOWNLOAD_URL === "string" ? foundMeta.DOWNLOAD_URL : undefined;
    if (foundDl) {
      try {
        return await downloadUrlBytes(foundDl);
      } catch (err) {
        log.debug(
          { messageId, err: err instanceof Error ? err.message : String(err) },
          "media download_url (RPC path) failed, falling back",
        );
      }
    }

    const ct = String(found.contentType ?? "");
    if (!MEDIA_TYPES.has(ct)) throw new Error(`not a media message: ${ct}`);

    if (found.chunks?.length) {
      try {
        found = await decryptE2EEMessageSafe(client, accountId, chatMid, found);
      } catch (err) {
        log.debug(
          { messageId, chatMid, err: err instanceof Error ? err.message : String(err) },
          "media message decrypt before OBS failed",
        );
      }
    }

    const isGroupLike = chatMid.startsWith("c") || chatMid.startsWith("r");
    const gk = isGroupLike ? groupKeyIdFromMessage(found) : null;
    let groupKeyMissing = false;
    if (gk != null) {
      try {
        await ensureGroupKeyById(client, chatMid, gk);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("NOT_FOUND") || msg.includes("no valid group key")) {
          groupKeyMissing = true;
          log.debug({ chatMid, gk, err: msg }, "group key not found, will skip E2EE");
        }
      }
    }

    let e2eeFailed = false;

    const tryDownload = async (): Promise<{ bytes: Uint8Array; contentType: string }> => {
      // グループ鍵が無い場合はE2EE復号をスキップしてOBSに直行
      if (found.chunks && !groupKeyMissing) {
        try {
          const file = await client.base.obs.downloadMediaByE2EE(found);
          if (file) {
            const ab = await file.arrayBuffer();
            return {
              bytes: new Uint8Array(ab),
              contentType: file.type || guessMediaMime(ct),
            };
          }
        } catch (err) {
          e2eeFailed = true;
          log.debug({ err, messageId }, "downloadMediaByE2EE failed, trying plain OBS");
        }
      }

      return await withTimeout(
        downloadObsMessageBytes(client, String(found.id), preview, ct),
        MEDIA_OBS_TIMEOUT_MS,
        "obsDownload",
      );
    };

    try {
      return await tryDownload();
    } catch (err) {
      // E2EE に失敗していてグループ鍵がある場合のみ鍵クリアしてリトライ
      // プレーン OBS 失敗のみの場合はリトライ不要（サーバ側の問題）
      if (gk != null && e2eeFailed) {
        await client.base.storage.delete(`e2eeGroupKeys:${chatMid}`).catch(() => undefined);
        await client.base.storage.delete(`e2eeGroupKeys:${chatMid}:${gk}`).catch(() => undefined);
        const e2eeKey = e2eeChatCacheKey(accountId, chatMid);
        groupKeyWarm.delete(e2eeKey);
        groupKeyWarmFailed.delete(e2eeKey);
        await ensureGroupKeyById(client, chatMid, gk);
        return await tryDownload();
      }
      setBoundedCacheEntry(mediaFailedAt, failureKey, Date.now(), MAX_EPHEMERAL_CACHE_ENTRIES);
      throw err;
    }
  });
}

function guessMediaMime(contentType: string): string {
  switch (String(contentType)) {
    case "IMAGE":
    case "1":
      return "image/jpeg";
    case "VIDEO":
    case "2":
      return "video/mp4";
    case "AUDIO":
    case "3":
      return "audio/m4a";
    default:
      return "application/octet-stream";
  }
}

/** ログアウト/アカウント切替時にこのモジュールの揮発キャッシュを解放する。 */
export function clearMediaCachesForAccount(accountId: string): void {
  deleteAccountPrefixed(mediaFailedAt, accountId);
}
