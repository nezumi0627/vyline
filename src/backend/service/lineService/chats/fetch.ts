/**
 * chats/fetch.ts — fetchChats / fetchBootstrap / fetchChatsCore と
 * fetchChatsInner（フェーズ関数のオーケストレーション）。
 */

import type { Chat } from "@vyline/types";
import { enqueueTalkRpcBackground } from "../../../line/clientManager.js";
import type { BootstrapPayload } from "../../../storage/chatStore.js";
import { getBootstrapPayload, getCacheMeta, getStoredChats } from "../../../storage/chatStore.js";
import { log, requireClient } from "../runtime.js";
import { CHATS_CACHE_MS, applyKnownChatMembership, chatsCache } from "../chatCache.js";
import { applyVylineCacheToChats, markSelfChats } from "./helpers.js";
import { fetchChatsSources } from "./sources.js";
import { resolveIncomingWatermarks } from "./watermarks.js";
import { guardAndSyncMembership } from "./membership.js";
import { buildGroupIndex, buildUserIndex } from "./indexes.js";
import { assembleChats } from "./assemble.js";
import { preserveStoredPreviews } from "./previews.js";
import { markOfficialChats } from "./officials.js";
import { schedulePreviewEnrichment } from "./enrich.js";
import { persistFetchedChats } from "./persist.js";
import { mergeWithStoredChats } from "./merge.js";

export async function fetchBootstrap(accountId: string): Promise<BootstrapPayload> {
  requireClient(accountId);
  const payload = await getBootstrapPayload(accountId);
  payload.chats = await applyKnownChatMembership(accountId, payload.chats);
  if (payload.chats.length > 0) {
    payload.chats = await markSelfChats(accountId, payload.chats);
  }
  return payload;
}
/**
 * チャット一覧取得。
 * グループ/ルーム: client.fetchJoinedChats()
 * 友達 (direct): client.fetchUsers()
 */
export async function fetchChats(
  accountId: string,
  opts?: { light?: boolean; force?: boolean; refresh?: boolean },
): Promise<Chat[]> {
  const chats = await applyKnownChatMembership(accountId, await fetchChatsCore(accountId, opts));
  const enriched = await applyVylineCacheToChats(accountId, chats);
  return markSelfChats(accountId, enriched);
}
async function fetchChatsCore(
  accountId: string,
  opts?: { light?: boolean; force?: boolean; refresh?: boolean },
): Promise<Chat[]> {
  const now = Date.now();
  const memCached = chatsCache.entry(accountId);

  if (!opts?.force) {
    const local = await getStoredChats(accountId);
    if (local.length > 0) {
      const meta = await getCacheMeta(accountId);
      const chatsAge = meta.chatsSyncedAt
        ? now - Date.parse(meta.chatsSyncedAt)
        : Number.POSITIVE_INFINITY;
      // disk cache の freshness を正本にする。プロセス再起動直後に memory cache が
      // 空でも、disk cache が新鮮なら remote RPC は再実行しない。
      const needsBg = Boolean(opts?.refresh) || chatsAge > CHATS_CACHE_MS;

      if (needsBg) {
        const syncPromise = enqueueTalkRpcBackground(accountId, async () => {
          const fresh = await fetchChatsInner(accountId, {
            light: opts?.light ?? true,
          });
          chatsCache.set(accountId, fresh);
          return fresh;
        });

        // refresh=true: 最大 3s 待って新鮮な一覧を返す（失敗時はローカル）
        if (opts?.refresh) {
          try {
            const raced = await Promise.race([
              syncPromise.then((c) => ({ ok: true as const, c })),
              new Promise<{ ok: false }>((resolve) =>
                setTimeout(() => resolve({ ok: false }), 3_000),
              ),
            ]);
            if (raced.ok) return raced.c;
          } catch (err) {
            log.debug({ accountId, err }, "refresh chats sync failed — local");
          }
          return local;
        }

        void syncPromise.catch((err) => {
          log.debug({ accountId, err }, "background chats sync failed");
        });
      }
      if (memCached && now - memCached.at < CHATS_CACHE_MS) {
        return memCached.value;
      }
      if (chatsAge <= CHATS_CACHE_MS) {
        chatsCache.set(accountId, local, { at: now });
      }
      return local;
    }
  }

  if (!opts?.force && memCached && now - memCached.at < CHATS_CACHE_MS) {
    return memCached.value;
  }

  try {
    const chats = await enqueueTalkRpcBackground(accountId, () => fetchChatsInner(accountId, opts));
    chatsCache.set(accountId, chats, { at: now });
    return chats;
  } catch (err) {
    if (memCached) {
      log.debug({ accountId, err }, "fetchChats failed — returning memory cache");
      return memCached.value;
    }
    const local = await getStoredChats(accountId);
    if (local.length > 0) {
      log.debug({ accountId, err }, "fetchChats failed — returning disk cache");
      return local;
    }
    throw err;
  }
}

async function fetchChatsInner(accountId: string, opts?: { light?: boolean }): Promise<Chat[]> {
  const client = requireClient(accountId);
  const sources = await fetchChatsSources(accountId, client);
  const { messageBoxes, joinedChats, users, storedChats, cacheMeta, storedIncomingIds } = sources;
  const selfMid = client.base.profile?.mid;
  const historyIncomingIds = await resolveIncomingWatermarks(
    accountId,
    client,
    selfMid,
    messageBoxes,
    storedIncomingIds,
    opts?.light,
  );
  await guardAndSyncMembership(accountId, sources);
  const storedChatsByMid = new Map(storedChats.map((chat) => [chat.mid, chat]));
  const groupByMid = buildGroupIndex(accountId, joinedChats, storedChatsByMid);
  const userByMid = buildUserIndex(users);
  const { result, boxById } = assembleChats({
    messageBoxes,
    groupByMid,
    userByMid,
    joinedChatsFetchFailed: sources.joinedChatsFetchFailed,
    selfMid,
    storedChatsByMid,
    cacheMeta,
    storedIncomingIds,
    historyIncomingIds,
    joinedChats,
    users,
  });
  await preserveStoredPreviews(accountId, result);
  await markOfficialChats(client, result, userByMid);
  schedulePreviewEnrichment(accountId, client, result, boxById);
  await persistFetchedChats(
    accountId,
    result,
    messageBoxes,
    users,
    userByMid,
    joinedChats,
    groupByMid,
  );
  return mergeWithStoredChats(accountId, result, storedChats, messageBoxes, users, joinedChats);
}
