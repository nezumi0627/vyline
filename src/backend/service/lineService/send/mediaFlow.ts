/**
 * lineService/send/mediaFlow.ts — 送信系: メディア flow キャッシュ・判定（media/mediaBatch 共用）。
 *
 * lineService/send.ts から挙動を変えずに切り出したもの。
 */

import { log, type requireClient } from "../runtime.js";
import { TtlCache } from "../cache.js";

export type MediaSendType = "image" | "video" | "audio" | "file" | "gif";

export type MediaBatchItem = {
  dataBase64: string;
  mimeType?: string;
  filename?: string;
  mediaType?: MediaSendType;
};

/** スクショ／画像など E2EE メディア送信 */
/** メディア送信は E2EE 鍵整備 + OBS アップロード + プレビューで時間がかかるため通常より長め */
export const MEDIA_SEND_TIMEOUT_MS = 90_000;

export const MEDIA_FLOW_REQSEQ = 1;

export const MEDIA_FLOW_CACHE_MAX_SIZE = 512;

/** determineMediaMessageFlow の結果。TTL はサーバー指定値（60s–6h に clamp）をエントリごとに持つ */
export const mediaFlowCache = new TtlCache<Record<string, number>>({
  ttlMs: null,
  maxSize: MEDIA_FLOW_CACHE_MAX_SIZE,
});

export function mediaContentTypeNumber(mediaType: MediaSendType): number {
  if (mediaType === "video") return 2;
  if (mediaType === "audio") return 3;
  if (mediaType === "file") return 14;
  return 1;
}

export async function determinePlainMediaFlow(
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
