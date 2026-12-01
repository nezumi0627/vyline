/**
 * lineService/chatCache.ts — チャット一覧・MessageBox の揮発キャッシュ。
 * box cursor / incoming watermark / membership の取得と invalidation。
 */

import type { Chat } from "@vyline/types";
import { LINEStruct } from "@vyline/protocol/stack/thrift";
import type { getClient } from "../../line/clientManager.js";
import { VylineStorage } from "../../storage/vylineStorage.js";
import { warmAccountCache, saveBoxOrder } from "../../storage/chatStore.js";
import { TtlCache } from "./cache.js";
import { log, withTimeout } from "./runtime.js";

export const CHATS_CACHE_MS = Number(process.env.VYLINE_CHATS_CACHE_MS ?? 60_000);

/** チャット一覧メモリキャッシュ（disk freshness が正本。RPC 失敗時の stale fallback 用に残す） */
export const chatsCache = new TtlCache<Chat[]>({ ttlMs: CHATS_CACHE_MS, maxSize: 32 });

// Keep membership outside chat rows: history imports/upserts must not resurrect exited groups.
export const chatMembershipStorage = new VylineStorage<Record<string, boolean>>(
  "chatMembership",
  () => ({}),
);

export async function applyKnownChatMembership(accountId: string, chats: Chat[]): Promise<Chat[]> {
  const membership = await chatMembershipStorage.load(accountId);
  return chats.map((chat) => (membership[chat.mid] === false ? { ...chat, left: true } : chat));
}

export async function rememberExitedChat(accountId: string, chatMid: string): Promise<void> {
  await chatMembershipStorage.mutate(accountId, (membership) => {
    membership[chatMid] = false;
  });
}

/** MessageBox 一覧。TTL はキー種別ごとに set 時に上書きする（forChats=full は長め） */
const messageBoxesCache = new TtlCache<any[]>({ ttlMs: null, maxSize: 64 });

const MESSAGE_BOXES_CACHE_MS = Number(process.env.VYLINE_MESSAGE_BOXES_CACHE_MS ?? 20_000);

export type IncomingWatermarkState = {
  head: string;
  headCursor: any;
  id: string | null;
  cursor: any;
  catchupTarget?: any;
  resumeCursor?: any;
  complete: boolean;
};

/** 受信 watermark のページングカーソル状態。TTL なし（head 不一致で明示 invalidate） */
export const incomingWatermarkCache = new TtlCache<IncomingWatermarkState>({
  ttlMs: null,
  maxSize: 2_048,
});

/** getMessageBoxes がハング/遅延してもメッセージ表示をブロックしないよう打ち切る */
export const MESSAGE_BOXES_TIMEOUT_MS = Number(
  process.env.VYLINE_MESSAGE_BOXES_TIMEOUT_MS ?? 5_000,
);

/** 全ボックス取得（ページングあり）は /S4 RPC を最大 10 本消費するため長めにキャッシュ
 *  （メッセージ同期の /S4 キューをブロックしない） */
const MESSAGE_BOXES_FULL_CACHE_MS = Number(
  process.env.VYLINE_MESSAGE_BOXES_FULL_CACHE_MS ?? 300_000,
);

/** チャットごとの MessageBox lastDeliveredMessageId キャッシュ
 *  — getMessageBoxes 全体取得を回避し、個別チャットのメッセージ取得を高速化 */
export const boxCursorCache = new TtlCache<{ endMessageId: any }>({
  ttlMs: Number(process.env.VYLINE_BOX_CURSOR_CACHE_MS ?? 30_000),
  maxSize: 2_048,
});

/** チャットの boxId 解決失敗を短時間スキップ（getMessageBoxes のハングを繰り返さない） */
export const boxCursorMiss = new TtlCache<true>({
  ttlMs: Number(process.env.VYLINE_BOX_CURSOR_MISS_MS ?? 15_000),
  maxSize: 2_048,
});

export const DELTA_RPC_TIMEOUT_MS = Number(process.env.VYLINE_DELTA_RPC_TIMEOUT_MS ?? 12_000);

export const TALK_FETCH_TIMEOUT_MS = Number(process.env.VYLINE_TALK_FETCH_TIMEOUT_MS ?? 45_000);

export async function fetchPreviousMessagesRpc(
  client: NonNullable<ReturnType<typeof getClient>>,
  boxId: string,
  endMessageId: any,
  limit: number,
  timeoutMs = TALK_FETCH_TIMEOUT_MS,
): Promise<any[]> {
  const talk = client.base.talk;
  return withTimeout(
    talk.client.request.request(
      LINEStruct.getPreviousMessagesV2WithRequest_args({
        request: {
          messageBoxId: boxId,
          endMessageId,
          messagesCount: limit,
        },
      }),
      "getPreviousMessagesV2WithRequest",
      talk.protocolType,
      true,
      talk.requestPath,
      {},
      timeoutMs,
    ),
    timeoutMs,
    "getPreviousMessagesV2WithRequest",
  );
}

const INCOMING_WATERMARK_PAGE_SIZE = 100;

export const INCOMING_WATERMARK_MAX_LOOKUPS_PER_REFRESH = 8;

export function incomingWatermarkHead(box: any): string {
  const marker = box.lastDeliveredMessageId;
  if (marker && typeof marker === "object") {
    return `${String(marker.messageId ?? marker.id ?? "")}:${String(marker.deliveredTime ?? "")}`;
  }
  return String(marker ?? "");
}

export function incomingIdFromRawMessages(
  messages: unknown[],
  selfMid: string,
): string | undefined {
  let latest: string | undefined;
  for (const value of messages) {
    if (!value || typeof value !== "object") continue;
    const message = value as { id?: unknown; from?: unknown; contentType?: unknown };
    if (message.from == null || String(message.from) === selfMid || message.id == null) continue;
    if (String(message.contentType) === "CHATEVENT" || String(message.contentType) === "18")
      continue;
    const id = String(message.id);
    try {
      if (!latest || BigInt(id) > BigInt(latest)) latest = id;
    } catch {
      if (!latest) latest = id;
    }
  }
  return latest;
}

export function incomingWatermarkPageResult(
  messages: unknown[],
  selfMid: string,
): { id?: string; cursor?: any; oldestId?: string; complete: boolean } {
  const id = incomingIdFromRawMessages(messages, selfMid);
  if (id) return { id, complete: true };
  if (messages.length < INCOMING_WATERMARK_PAGE_SIZE) return { complete: true };
  const oldest = messages.at(-1) as
    | { id?: unknown; deliveredTime?: unknown; createdTime?: unknown }
    | undefined;
  if (oldest?.id == null) return { complete: true };
  return {
    cursor: {
      messageId: BigInt(String(oldest.id)),
      deliveredTime: BigInt(String(oldest.deliveredTime ?? oldest.createdTime ?? 0)),
    },
    oldestId: String(oldest.id),
    complete: false,
  };
}

export function incomingWatermarkCursorReachedTarget(oldestId: string, target: any): boolean {
  const targetId = target?.messageId ?? target?.id;
  if (targetId == null) return false;
  try {
    return BigInt(oldestId) <= BigInt(String(targetId));
  } catch {
    return oldestId === String(targetId);
  }
}

export async function fetchIncomingWatermarkFromHistory(
  client: NonNullable<ReturnType<typeof getClient>>,
  box: any,
  selfMid: string,
  cursor: any,
): Promise<{ id?: string; cursor?: any; oldestId?: string; complete: boolean }> {
  if (!cursor) return { complete: true };
  const messages = await fetchPreviousMessagesRpc(
    client,
    String(box.id),
    cursor,
    INCOMING_WATERMARK_PAGE_SIZE,
    3_000,
  );
  return incomingWatermarkPageResult(messages, selfMid);
}

/** チャット一覧の送信連投より前にある受信IDも取得できるよう、直近10件を要求する。 */
const DESKTOP_MESSAGE_BOX_LIST_REQUEST = {
  activeOnly: true,
  withUnreadCount: true,
  lastMessagesPerMessageBoxCount: 10,
} as const;

/**
 * Desktop 準拠: 全メッセージボックスを取得（activeOnly=false）。
 * プレフィックス別（c/u/r）に minChatId/maxChatId でページングし、
 * 最後に最新メッセージ順へソートして返す。
 */
async function fetchAllMessageBoxes(
  client: NonNullable<ReturnType<typeof getClient>>,
): Promise<any[]> {
  const all: any[] = [];
  const prefixes = ["c", "u", "r"];
  for (const p of prefixes) {
    // A partial roster must not replace the complete cached sidebar.
    try {
      let min = `${p}00000000000000000000000000000000`;
      const max = `${p}fffffffffffffffffffffffffffffff`;
      for (let i = 0; i < 12; i++) {
        const res = await client.base.talk.getMessageBoxes({
          messageBoxListRequest: {
            activeOnly: false,
            withUnreadCount: true,
            lastMessagesPerMessageBoxCount: 10,
            minChatId: min,
            maxChatId: max,
          },
        });
        const pageBoxes = res.messageBoxes ?? [];
        all.push(...pageBoxes);
        if (!res.hasNext || pageBoxes.length === 0) break;
        min = String((pageBoxes.at(-1) as { id?: unknown })?.id ?? max);
      }
    } catch (err) {
      log.debug({ prefix: p, err }, "fetchAllMessageBoxes prefix failed");
      throw err;
    }
  }
  return all.sort((a, b) => {
    const ta = Number(
      (a as { lastDeliveredMessageId?: { deliveredTime?: unknown } }).lastDeliveredMessageId
        ?.deliveredTime ?? 0,
    );
    const tb = Number(
      (b as { lastDeliveredMessageId?: { deliveredTime?: unknown } }).lastDeliveredMessageId
        ?.deliveredTime ?? 0,
    );
    return tb - ta;
  });
}

function messageBoxesCacheKey(accountId: string, forChats: boolean): string {
  return forChats ? `${accountId}:chats` : `${accountId}:all`;
}

export async function fetchMessageBoxesCached(
  accountId: string,
  client: NonNullable<ReturnType<typeof getClient>>,
  opts?: { force?: boolean; forChats?: boolean },
): Promise<any[]> {
  const forChats = opts?.forChats ?? false;
  const key = messageBoxesCacheKey(accountId, forChats);
  const ttl = forChats ? MESSAGE_BOXES_FULL_CACHE_MS : MESSAGE_BOXES_CACHE_MS;
  if (!opts?.force) {
    const cached = messageBoxesCache.get(key);
    if (cached) return cached;
  }
  // TTL の起点は取得開始時（従来の意味論）— 全件取得は複数ページを順に読むため完了時起点だと実質延長される
  const startedAt = Date.now();
  const boxes = forChats
    ? await fetchAllMessageBoxes(client)
    : (await client.base.talk.getMessageBoxes({ messageBoxListRequest: {} })).messageBoxes;
  messageBoxesCache.set(key, boxes, { at: startedAt, ttlMs: ttl });

  if (forChats && boxes.length > 0) {
    void saveBoxOrder(
      accountId,
      boxes.map((b: { id: string }) => String(b.id)),
    ).catch(() => undefined);
  }

  return boxes;
}

export function invalidateMessageBoxesCache(accountId: string): void {
  messageBoxesCache.delete(messageBoxesCacheKey(accountId, true));
  messageBoxesCache.delete(messageBoxesCacheKey(accountId, false));
}

export function invalidateBoxCursorCache(accountId: string, chatMid?: string): void {
  if (chatMid) {
    boxCursorCache.delete(`${accountId}:${chatMid}`);
    boxCursorMiss.delete(`${accountId}:${chatMid}`);
  } else {
    // アカウント全体のボックスキャッシュをクリア
    boxCursorCache.clearAccount(accountId);
    boxCursorMiss.clearAccount(accountId);
  }
}

export async function warmLineCache(accountId: string): Promise<void> {
  // セッション/プロフィール等の軽量キャッシュだけを温める。
  // メッセージ履歴の一括インデックスは暗黙実行しない。
  await warmAccountCache(accountId);
}
