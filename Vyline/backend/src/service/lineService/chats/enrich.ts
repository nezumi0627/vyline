/**
 * chats/enrich.ts — fetchChatsInner フェーズ I: E2EE プレビュー復号の非同期エンリッチ（応答を待たせない）。
 */

import {
  recordPreviewDecryptFailure,
  shouldSkipPreviewDecrypt,
} from "../../previewDecryptBackoff.js";
import { isUnresolvedLastMessagePreview, upsertChats } from "../../../storage/chatStore.js";
import type { StoredChat } from "../../../storage/chatStoreTypes.js";
import {
  decryptE2EEMessageSafe,
  ensureE2EEIdentityCached,
  ensureGroupE2EEKey,
  previewDecryptFailed,
  previewEnrichInflight,
} from "../e2ee.js";

import type { Chat } from "@vyline/types";
import type { LineClient } from "./types.js";
import { previewFromBoxMessage } from "./helpers.js";

export function schedulePreviewEnrichment(
  accountId: string,
  client: LineClient,
  result: Chat[],
  boxById: Map<string, any>,
): void {
  // E2EE の最終メッセージは text が空なので、上位チャットだけ復号してプレビューを埋める。
  // フロントは常に light で取るので、light でも裏で復号して保存し、次の取得で返す。
  // 保存済みの復号済みプレビューがあるもの・前に読めなかったものは試さない。
  if (!previewEnrichInflight.has(accountId)) {
    const toEnrich = result
      .filter((c) => {
        if (!isUnresolvedLastMessagePreview(c.lastMessagePreview)) return false;
        if (
          c.lastMessageId &&
          shouldSkipPreviewDecrypt(previewDecryptFailed, `${accountId}:${c.lastMessageId}`)
        ) {
          return false;
        }
        const box = boxById.get(c.mid) as { lastMessages?: unknown[] } | undefined;
        const last = box?.lastMessages?.[0] as { chunks?: unknown[]; text?: string } | undefined;
        return (
          Array.isArray(last?.chunks) &&
          last.chunks.length > 0 &&
          !(typeof last.text === "string" && last.text.trim())
        );
      })
      .slice(0, 30);

    // プレビュー復号は応答を待たせず非同期で（switch 時の「暗号化メッセージ」化を防ぐ）
    if (toEnrich.length > 0) previewEnrichInflight.add(accountId);
    void (async () => {
      if (toEnrich.length === 0) return;
      try {
        try {
          await ensureE2EEIdentityCached(client, accountId);
        } catch {
          /* ignore */
        }
        await Promise.all(
          toEnrich.map(async (chat) => {
            const box = boxById.get(chat.mid) as { lastMessages?: unknown[] } | undefined;
            const last = box?.lastMessages?.[0] as any;
            if (!last) return;
            try {
              await ensureGroupE2EEKey(client, accountId, chat.mid);
              const dec = await decryptE2EEMessageSafe(client, accountId, chat.mid, last);
              const preview = previewFromBoxMessage(dec);
              if (isUnresolvedLastMessagePreview(preview)) {
                if (chat.lastMessageId) {
                  recordPreviewDecryptFailure(
                    previewDecryptFailed,
                    `${accountId}:${chat.lastMessageId}`,
                  );
                }
                return;
              }
              chat.lastMessagePreview = preview;
            } catch {
              if (chat.lastMessageId) {
                recordPreviewDecryptFailure(
                  previewDecryptFailed,
                  `${accountId}:${chat.lastMessageId}`,
                );
              }
            }
          }),
        );
        await upsertChats(
          accountId,
          result.map((c) => {
            const row: StoredChat = {
              mid: c.mid,
              name: c.name,
              kind: c.kind,
              hasMessages: c.hasMessages,
              updatedAt: new Date().toISOString(),
            };
            if (c.lastMessageTime) row.lastMessageTime = c.lastMessageTime;
            if (c.lastMessageId) row.lastMessageId = c.lastMessageId;
            if (c.lastMessagePreview) row.lastMessagePreview = c.lastMessagePreview;
            if (c.thumbnailUrl) row.thumbnailUrl = c.thumbnailUrl;
            if (c.unreadCount != null) row.unreadCount = c.unreadCount;
            if (c.isOfficial) row.isOfficial = true;
            return row;
          }),
        );
      } catch {
        /* プレビュー復号はベストエフォート */
      } finally {
        previewEnrichInflight.delete(accountId);
      }
    })();
  }
}
