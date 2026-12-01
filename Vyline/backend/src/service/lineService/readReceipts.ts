/**
 * lineService/readReceipts.ts — 既読・未読・watermark。
 * 既読範囲の取得/正規化、メンバー既読位置、markAsRead 系。
 */

import type { Message } from "@vyline/types";
import { AuthService } from "../../auth/mod.js";
import { enqueueTalkRpcBackground } from "../../line/clientManager.js";
import { VylineStorage } from "../../storage/vylineStorage.js";
import {
  getReadSnapshotV4,
  indexReadIntervalsV4,
  markReadSnapshotV4Stale,
  normalizeReadIntervalsV4,
  readersAtMessageV4,
  readRangesFromSnapshotV4,
  replaceReadSnapshotV4,
} from "../../storage/readEngineV4.js";
import { markStoredMessagesReadThrough } from "../../storage/chatStore.js";
import {
  READ_RANGE_TIMEOUT_MS,
  log,
  requireClient,
  resolveMyMid,
  withRetryOnReset,
  withTimeout,
} from "./runtime.js";
import { TtlCache } from "./cache.js";
import { chatsCache, invalidateBoxCursorCache, invalidateMessageBoxesCache } from "./chatCache.js";

const READ_RANGE_MIN_INTERVAL_MS = Number(process.env.VYLINE_READ_RANGE_MIN_INTERVAL_MS ?? 5_000);

const READ_RANGE_CIRCUIT_MS = Number(process.env.VYLINE_READ_RANGE_CIRCUIT_MS ?? 180_000);

type ReadRangeCacheEntry = {
  at: number;
  ranges: Array<{ chatId?: string; ranges?: unknown }>;
  failStreak: number;
};

const readRangeStorage = new VylineStorage<Record<string, ReadRangeCacheEntry>>(
  "readRanges",
  () => ({}),
);

/** fetchMessagesInner のバックグラウンド既読 RPC をチャットごとに間引く（毎 fetch で force 実行しない） */
export const READ_RANGE_BG_MS = Number(process.env.VYLINE_READ_RANGE_BG_MS ?? 60_000);

export const readRangeBgAt = new TtlCache<true>({ ttlMs: READ_RANGE_BG_MS, maxSize: 2_048 });

/** メッセージを既読にする（最新メッセージ ID を渡す） */
export async function markAsRead(
  accountId: string,
  chatMid: string,
  lastMessageId?: string,
): Promise<string | undefined> {
  // Refresh token before making read request
  await AuthService.tryRefreshToken(accountId);

  const client = requireClient(accountId);
  let messageId = lastMessageId?.trim() || "";
  // 楽観的送信の仮 ID はサーバに送れない
  if (messageId.startsWith("pending_")) messageId = "";

  if (!messageId) {
    try {
      const boxesResult = await withRetryOnReset(
        () => client.base.talk.getMessageBoxes({ messageBoxListRequest: {} }),
        "markAsRead.getMessageBoxes",
      );
      const box = boxesResult.messageBoxes.find((b: { id: string }) => b.id === chatMid) as
        | { lastDeliveredMessageId?: { messageId?: string | bigint | number } }
        | undefined;
      const rawId = box?.lastDeliveredMessageId?.messageId;
      if (rawId != null && String(rawId).trim() !== "") {
        messageId = String(rawId);
      }
    } catch (err) {
      rethrowReadReceiptFailure(err, accountId, chatMid);
    }
  }

  if (!messageId) {
    log.debug({ accountId, chatMid }, "markAsRead skipped: no valid lastMessageId");
    return undefined;
  }

  try {
    // sessionId は送らない。Vyline はセッション追跡を持たず、従来は thrift BYTE
    // フィールドが writer 側で省略されていたため wire 上も存在しなかった。
    // プロトコル更新で BYTE が書かれるようになったが、0 を新たに送り始めるより
    // 従来どおり省略する方が安全なため、ここでは渡さない。
    await client.base.talk.sendChatChecked({
      seq: await client.base.getReqseq(),
      chatMid,
      lastMessageId: messageId,
    });
    await markStoredMessagesReadThrough(accountId, chatMid, messageId);
    // 次のチャット一覧更新が既読前のMessageBox/Chatキャッシュを再利用しないようにする。
    invalidateMessageBoxesCache(accountId);
    chatsCache.delete(accountId);
    invalidateBoxCursorCache(accountId, chatMid);
    log.info({ accountId, chatMid, lastMessageId: messageId }, "chat marked as read");
    return messageId;
  } catch (err) {
    rethrowReadReceiptFailure(err, accountId, chatMid);
  }
}

export function rethrowReadReceiptFailure(err: unknown, accountId: string, chatMid: string): never {
  const msg = err instanceof Error ? err.message : String(err);
  log.warn({ accountId, chatMid, err: msg }, "markAsRead failed; caller may retry");
  throw err;
}

type ReadTarget = { chatMid: string; lastMessageId: string };

/** getMessageBoxes の結果から通常トークの既読送信対象を抽出する。 */
export function readTargetsFromMessageBoxes(
  boxes: ReadonlyArray<{
    id: string;
    unreadCount?: string | number | bigint;
    lastDeliveredMessageId?: { messageId?: string | number | bigint };
  }>,
  chatMids?: ReadonlySet<string>,
): ReadTarget[] {
  return boxes.flatMap((box) => {
    if (chatMids && !chatMids.has(box.id)) return [];
    if (Number(box.unreadCount ?? 0) <= 0) return [];
    const messageId = String(box.lastDeliveredMessageId?.messageId ?? "").trim();
    return messageId ? [{ chatMid: box.id, lastMessageId: messageId }] : [];
  });
}

/** 複数チャットを既読にする。LINE側に通常トーク用bulk APIはないため順次送信する。 */
export async function markAsReadBatch(
  accountId: string,
  targets: readonly ReadTarget[],
): Promise<number> {
  let count = 0;
  for (const target of targets) {
    await markAsRead(accountId, target.chatMid, target.lastMessageId);
    count++;
  }
  return count;
}

/** 未読の通常トークを全て既読にする。Squareのbulk APIは通常トークには使えない。 */
export async function markAllAsRead(
  accountId: string,
  chatMids?: readonly string[],
): Promise<number> {
  const client = requireClient(accountId);
  const boxesResult = await withRetryOnReset(
    () => client.base.talk.getMessageBoxes({ messageBoxListRequest: {} }),
    "markAllAsRead.getMessageBoxes",
  );
  const allowed = chatMids ? new Set(chatMids) : undefined;
  return markAsReadBatch(accountId, readTargetsFromMessageBoxes(boxesResult.messageBoxes, allowed));
}

/**
 * 既読レンジ取得。DM の seen 判定やグループ既読補強に使う。
 * 失敗しても空配列（呼び出し側で無視可）。
 */
export async function fetchReadRanges(
  accountId: string,
  chatMid: string,
  opts?: { force?: boolean },
): Promise<Array<{ chatId?: string; ranges?: unknown }>> {
  const now = Date.now();
  const cached = getReadSnapshotV4(accountId, chatMid);
  const cachedRanges = readRangesFromSnapshotV4(chatMid, cached);
  const lastAttemptAt = cached ? Date.parse(cached.attemptedAt) : 0;

  if (!opts?.force && cached && lastAttemptAt > 0) {
    if (cached.failStreak >= 3 && now - lastAttemptAt < READ_RANGE_CIRCUIT_MS) {
      return cachedRanges;
    }
    if (now - lastAttemptAt < READ_RANGE_MIN_INTERVAL_MS) {
      return cachedRanges;
    }
  }

  const client = requireClient(accountId);
  const talk = client.base.talk;

  try {
    // 型付きTalk APIを使う。raw requestへ手動で syncReason を渡すと、
    // 実装差分によって success list を正しく復号できず空レンジになる。
    const res = await enqueueTalkRpcBackground(accountId, () =>
      withTimeout(
        talk.getMessageReadRange({ chatIds: [chatMid] }),
        READ_RANGE_TIMEOUT_MS,
        "getMessageReadRange",
      ),
    );

    const ranges = normalizeMessageReadRanges(res);

    const explicitChat = ranges.find((entry) => String(entry.chatId ?? "") === chatMid);
    if (explicitChat && explicitChat.ranges != null) {
      const intervals = normalizeReadIntervalsV4(ranges, chatMid, "");
      if (intervals) {
        replaceReadSnapshotV4(accountId, chatMid, intervals);
        return ranges;
      }
    }
    markReadSnapshotV4Stale(accountId, chatMid);
    return readRangesFromSnapshotV4(chatMid, getReadSnapshotV4(accountId, chatMid));
  } catch (err) {
    const failStreak = markReadSnapshotV4Stale(accountId, chatMid);
    if (failStreak === 1 || failStreak % 10 === 0) {
      log.debug(
        { accountId, chatMid, failStreak, err },
        "getMessageReadRange failed (using cache/backoff)",
      );
    }
    return readRangesFromSnapshotV4(chatMid, getReadSnapshotV4(accountId, chatMid));
  }
}

/** getMessageReadRange の生レスポンスを、実装内で扱う配列へ正規化する。 */
export function normalizeMessageReadRanges(
  res: unknown,
): Array<{ chatId?: string; ranges?: unknown }> {
  if (Array.isArray(res)) return res as Array<{ chatId?: string; ranges?: unknown }>;
  if (!res || typeof res !== "object") return [];
  const wrapped = res as { success?: unknown; messageReadRanges?: unknown };
  const candidate = wrapped.success ?? wrapped.messageReadRanges;
  return Array.isArray(candidate)
    ? (candidate as Array<{ chatId?: string; ranges?: unknown }>)
    : [];
}

type ReadRangeRow = Record<string, unknown>;

/** Thrift 復号後: 配列または { "0": row } のどちらも来る */
function asReadRangeRows(value: unknown): ReadRangeRow[] {
  if (Array.isArray(value)) {
    return value.filter((v): v is ReadRangeRow => v != null && typeof v === "object");
  }
  if (value && typeof value === "object") {
    const row = value as ReadRangeRow;
    if (row.endMessageId != null || row.lastMessageId != null || row.startMessageId != null) {
      return [row];
    }
    return Object.values(value as Record<string, unknown>).filter(
      (v): v is ReadRangeRow => v != null && typeof v === "object",
    );
  }
  return [];
}

/** 名前付き / 数値フィールド (2=endMessageId) 両対応 */
function endMessageIdFromRow(row: ReadRangeRow): string | number | bigint | undefined {
  const v = row.endMessageId ?? row.lastMessageId ?? row[2];
  if (typeof v === "bigint" || typeof v === "number" || typeof v === "string") return v;
  return undefined;
}

function toBigIntId(id: string | number | bigint | undefined): bigint | null {
  if (id == null || id === "") return null;
  try {
    return BigInt(String(id));
  } catch {
    return null;
  }
}

/** 相手の既読ウォーターマーク（messageId 数値比較用の最大値）を推定 */
export function peerReadUpToMessageId(
  ranges: Array<{ chatId?: string; ranges?: unknown }>,
  chatMid: string,
  myMid: string,
): string | null {
  const entry = ranges.find((r) => String(r.chatId ?? "") === chatMid);
  if (!entry?.ranges) return null;

  let best: bigint | null = null;
  const consider = (id: string | number | bigint | undefined) => {
    const n = toBigIntId(id);
    if (n == null) return;
    if (best == null || n > best) best = n;
  };

  const raw = entry.ranges;
  if (Array.isArray(raw)) {
    for (const r of raw) {
      if (!r || typeof r !== "object") continue;
      const row = r as ReadRangeRow & { memberMid?: string };
      if (row.memberMid && row.memberMid === myMid) continue;
      consider(endMessageIdFromRow(row));
    }
  } else if (raw && typeof raw === "object") {
    for (const [mid, list] of Object.entries(raw as Record<string, unknown>)) {
      if (mid === myMid) continue;
      for (const row of asReadRangeRows(list)) {
        consider(endMessageIdFromRow(row));
      }
    }
  }
  return best === null ? null : String(best);
}

type MemberReadWatermark = { mid: string; upTo: bigint };

/** ranges → メンバーごとの既読ウォーターマーク（自分除外） */
export function memberReadWatermarks(
  ranges: Array<{ chatId?: string; ranges?: unknown }>,
  chatMid: string,
  myMid: string,
): MemberReadWatermark[] {
  const entry = ranges.find((r) => String(r.chatId ?? "") === chatMid);
  if (!entry?.ranges) return [];

  const byMid = new Map<string, bigint>();
  const push = (mid: string, id: string | number | bigint | undefined) => {
    if (!mid || mid === myMid) return;
    const n = toBigIntId(id);
    if (n == null) return;
    const existing = byMid.get(mid);
    if (existing == null || n > existing) byMid.set(mid, n);
  };

  const raw = entry.ranges;
  if (Array.isArray(raw)) {
    for (const r of raw) {
      if (!r || typeof r !== "object") continue;
      const row = r as ReadRangeRow & { memberMid?: string };
      if (row.memberMid) push(row.memberMid, endMessageIdFromRow(row));
    }
  } else if (raw && typeof raw === "object") {
    for (const [mid, list] of Object.entries(raw as Record<string, unknown>)) {
      for (const row of asReadRangeRows(list)) {
        push(mid, endMessageIdFromRow(row));
      }
    }
  }
  return [...byMid].map(([mid, upTo]) => ({ mid, upTo }));
}

/** 自分の送信メッセージにグループ既読数・既読者 mid を付与 */
export function attachGroupReadReceipts(
  messages: Message[],
  watermarks: MemberReadWatermark[],
): void {
  if (watermarks.length === 0) return;
  for (const m of messages) {
    if (!m.isMyMessage) continue;
    let msgId: bigint;
    try {
      msgId = BigInt(m.id);
    } catch {
      continue;
    }
    const readers = watermarks.filter((w) => w.upTo >= msgId).map((w) => w.mid);
    if (readers.length === 0) {
      if (m.readCount == null) m.readCount = 0;
      continue;
    }
    // 別ポーリングで得た既読者を失わない。既読は後から巻き戻らないため単調に保持する。
    const mergedReaders = [...new Set([...(m.readBy ?? []), ...readers])];
    if (m.readCount == null || mergedReaders.length > m.readCount) {
      m.readCount = mergedReaders.length;
    }
    m.readBy = mergedReaders;
  }
}

/** 既読レンジをメッセージ配列に適用（DM seen / グループ readBy） */
export function applyReadReceiptsToMessages(
  messages: Message[],
  ranges: Array<{ chatId?: string; ranges?: unknown }>,
  chatMid: string,
  myMid: string,
): void {
  const exactIntervals = normalizeReadIntervalsV4(ranges, chatMid, myMid);
  if (exactIntervals) {
    const intervalIndex = indexReadIntervalsV4(exactIntervals);
    for (const message of messages) {
      if (!message.isMyMessage) continue;
      const readers = readersAtMessageV4(intervalIndex, message.id).filter((mid) => mid !== myMid);
      if (chatMid.startsWith("u")) {
        message.seen = readers.includes(chatMid);
      } else if (chatMid.startsWith("c") || chatMid.startsWith("r")) {
        message.readBy = [...new Set(readers)];
        message.readCount = message.readBy.length;
      }
    }
    return;
  }
  if (chatMid.startsWith("u")) {
    const upTo = peerReadUpToMessageId(ranges, chatMid, myMid);
    if (!upTo) return;
    const upToN = BigInt(upTo);
    for (const m of messages) {
      if (!m.isMyMessage) continue;
      try {
        if (BigInt(m.id) <= upToN) m.seen = true;
      } catch {
        /* ignore */
      }
    }
    return;
  }
  if (chatMid.startsWith("c") || chatMid.startsWith("r")) {
    const marks = memberReadWatermarks(ranges, chatMid, myMid);
    attachGroupReadReceipts(messages, marks);
  }
}

/** 軽量既読更新（ポーリング用） — 失敗時は空を返し HTTP 500 にしない */
type ReadReceiptsResult = {
  /** メッセージID → 既読状態 */
  receipts: Record<string, { seen?: boolean; readCount?: number; readBy?: string[] }>;
  /** DM: 相手が既読した自分のメッセージID の最大値（これを超えない id は全て既読） */
  peerReadUpTo?: string;
  /** グループ/ルーム: メンバーごとの既読ウォーターマーク */
  memberReadWatermarks?: Array<{ mid: string; upTo: string }>;
  /** v4 exact ranges; intervals are authoritative and may contain gaps. */
  readSnapshotV4?: ReturnType<typeof getReadSnapshotV4>;
};

type ReadWatermarksResult = Pick<ReadReceiptsResult, "peerReadUpTo" | "memberReadWatermarks"> & {
  readSnapshotV4?: NonNullable<ReadReceiptsResult["readSnapshotV4"]>;
};

async function getReadWatermarksForChat(
  accountId: string,
  chatMid: string,
  opts?: { force?: boolean },
): Promise<ReadWatermarksResult> {
  try {
    await AuthService.tryRefreshToken(accountId);
    const client = requireClient(accountId);
    const myMid = await resolveMyMid(client, accountId);
    let ranges = await fetchReadRanges(accountId, chatMid, { force: opts?.force === true });
    let readSnapshotV4 = getReadSnapshotV4(accountId, chatMid);
    if (!readSnapshotV4 && !opts?.force) {
      ranges = await fetchReadRanges(accountId, chatMid, { force: true });
      readSnapshotV4 = getReadSnapshotV4(accountId, chatMid);
    }

    if (chatMid.startsWith("u")) {
      const upTo = peerReadUpToMessageId(ranges, chatMid, myMid);
      return {
        ...(upTo ? { peerReadUpTo: upTo } : {}),
        ...(readSnapshotV4 ? { readSnapshotV4 } : {}),
      };
    }
    if (chatMid.startsWith("c") || chatMid.startsWith("r")) {
      const marks = memberReadWatermarks(ranges, chatMid, myMid);
      return {
        memberReadWatermarks: marks.map((mark) => ({ mid: mark.mid, upTo: String(mark.upTo) })),
        ...(readSnapshotV4 ? { readSnapshotV4 } : {}),
      };
    }
    return readSnapshotV4 ? { readSnapshotV4 } : {};
  } catch (err) {
    log.debug({ accountId, chatMid, err }, "getReadWatermarksForChat failed");
    return {};
  }
}

export async function getReadReceiptsForChat(
  accountId: string,
  chatMid: string,
  messageIds: string[],
  opts?: { force?: boolean },
): Promise<ReadReceiptsResult> {
  const watermarks = await getReadWatermarksForChat(accountId, chatMid, opts);
  const receipts: ReadReceiptsResult["receipts"] = {};
  if (watermarks.readSnapshotV4 && !watermarks.readSnapshotV4.stale) {
    const intervalIndex = indexReadIntervalsV4(watermarks.readSnapshotV4.intervals);
    const ownMid =
      chatMid.startsWith("c") || chatMid.startsWith("r")
        ? await resolveMyMid(requireClient(accountId), accountId)
        : "";
    for (const id of messageIds) {
      const readers = readersAtMessageV4(intervalIndex, id);
      if (chatMid.startsWith("u")) {
        if (readers.includes(chatMid)) receipts[id] = { seen: true };
      } else if (chatMid.startsWith("c") || chatMid.startsWith("r")) {
        const groupReaders = readers.filter((mid) => mid !== ownMid);
        receipts[id] = { readCount: groupReaders.length, readBy: groupReaders };
      }
    }
    return { receipts, ...watermarks };
  }
  if (watermarks.peerReadUpTo) {
    const upTo = BigInt(watermarks.peerReadUpTo);
    for (const id of messageIds) {
      try {
        if (BigInt(id) <= upTo) receipts[id] = { seen: true };
      } catch {
        /* Ignore non-numeric local IDs. */
      }
    }
  } else if (watermarks.memberReadWatermarks) {
    const marks = watermarks.memberReadWatermarks.flatMap((mark) => {
      try {
        return [{ mid: mark.mid, upTo: BigInt(mark.upTo) }];
      } catch {
        return [];
      }
    });
    for (const id of messageIds) {
      let messageId: bigint;
      try {
        messageId = BigInt(id);
      } catch {
        continue;
      }
      const readers = marks.filter((mark) => mark.upTo >= messageId).map((mark) => mark.mid);
      receipts[id] = { readCount: readers.length, readBy: readers };
    }
  }
  return { receipts, ...watermarks };
}

/** ログアウト/アカウント切替時に永続既読レンジストレージを解放する。揮発キャッシュは cache.ts の registry が掃除する。 */
export async function releaseReadReceiptStorage(accountId: string): Promise<void> {
  await readRangeStorage.release(accountId);
}
