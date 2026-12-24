/**
 * chats/watermarks.ts — fetchChatsInner フェーズ B: 未読チャットの最新受信メッセージ ID 解決。
 */

import { log } from "../runtime.js";
import {
  INCOMING_WATERMARK_MAX_LOOKUPS_PER_REFRESH,
  fetchIncomingWatermarkFromHistory,
  incomingWatermarkCache,
  incomingWatermarkCursorReachedTarget,
  incomingWatermarkHead,
} from "../chatCache.js";

import type { LineClient } from "./types.js";
import { boxMeta } from "./helpers.js";

let incomingWatermarkLookupOffset = 0;

export async function resolveIncomingWatermarks(
  accountId: string,
  client: LineClient,
  selfMid: string | undefined,
  messageBoxes: any[],
  storedIncomingIds: Record<string, string>,
  light: boolean | undefined,
): Promise<Map<string, string>> {
  const historyIncomingIds = new Map<string, string>();
  if (selfMid && !light) {
    const candidates = messageBoxes.filter((box: any) => {
      const mid = String(box.id);
      const key = `${accountId}:${mid}`;
      let cached = incomingWatermarkCache.get(key);
      if (cached?.complete && cached.head !== incomingWatermarkHead(box)) {
        incomingWatermarkCache.delete(key);
        cached = undefined;
      }
      if (cached?.id) {
        historyIncomingIds.set(mid, cached.id);
        return false;
      }
      if (cached?.complete) return false;
      return (
        Number(box.unreadCount ?? 0) > 0 &&
        !storedIncomingIds[mid] &&
        !boxMeta(box, selfMid).lastIncomingMessageId &&
        Boolean(box.lastDeliveredMessageId)
      );
    });
    const start = candidates.length ? incomingWatermarkLookupOffset % candidates.length : 0;
    const unresolved = Array.from(
      { length: Math.min(candidates.length, INCOMING_WATERMARK_MAX_LOOKUPS_PER_REFRESH) },
      (_, index) => candidates[(start + index) % candidates.length],
    );
    incomingWatermarkLookupOffset += unresolved.length;
    // Advance at most eight chats by one short history page per refresh. Cursor state and
    // round-robin selection let later refreshes reach older messages and every unread chat.
    for (let offset = 0; offset < unresolved.length; offset += 4) {
      await Promise.all(
        unresolved.slice(offset, offset + 4).map(async (box: any) => {
          try {
            const mid = String(box.id);
            const key = `${accountId}:${mid}`;
            const cached = incomingWatermarkCache.get(key);
            let cursor = cached?.cursor ?? box.lastDeliveredMessageId;
            let catchupTarget = cached?.catchupTarget;
            let resumeCursor = cached?.resumeCursor;
            if (cached && !cached.complete && cached.head !== incomingWatermarkHead(box)) {
              catchupTarget ??= cached.headCursor;
              resumeCursor ??= cached.cursor;
              cursor = box.lastDeliveredMessageId;
            }
            const result = await fetchIncomingWatermarkFromHistory(client, box, selfMid, cursor);
            if (
              !result.id &&
              result.oldestId &&
              catchupTarget &&
              incomingWatermarkCursorReachedTarget(result.oldestId, catchupTarget)
            ) {
              cursor = resumeCursor ?? result.cursor;
              catchupTarget = undefined;
              resumeCursor = undefined;
            } else {
              cursor = result.cursor;
            }
            incomingWatermarkCache.set(key, {
              head: incomingWatermarkHead(box),
              headCursor: box.lastDeliveredMessageId,
              id: result.id ?? null,
              cursor,
              catchupTarget,
              resumeCursor,
              complete: result.complete,
            });
            if (result.id) historyIncomingIds.set(mid, result.id);
          } catch (err) {
            log.debug(
              { accountId, chatMid: String(box.id), err },
              "incoming watermark lookup failed",
            );
          }
        }),
      );
    }
  }
  return historyIncomingIds;
}
