/**
 * 既読ウォーターマークの計算と適用、遅延着信の未読カウント解決。
 */

import type { Chat, Message } from "../store-types.js";
import { deferredPeerMessagesByChat, getRestoredChatPrefs } from "./runtime.js";

export function isMessageIdAtOrAfter(candidate: string, target: string): boolean {
  try {
    return BigInt(candidate) >= BigInt(target);
  } catch {
    return candidate === target;
  }
}

export function isReceiptMarkerAtOrAfter(
  candidate: string,
  target: string,
  candidateResolvedId?: string,
): boolean {
  if (candidate.startsWith("box:") && target.startsWith("box:")) {
    return Number(candidate.slice(4)) >= Number(target.slice(4));
  }
  if (candidate.startsWith("box:") && candidateResolvedId) {
    return isMessageIdAtOrAfter(candidateResolvedId, target);
  }
  if (candidate.startsWith("box:") || target.startsWith("box:")) return candidate === target;
  return isMessageIdAtOrAfter(candidate, target);
}

export function deferPeerMessages(
  chatId: string,
  messages: Message[],
  baselineUnread: number,
): void {
  let deferred = deferredPeerMessagesByChat.get(chatId);
  if (!deferred) {
    deferred = { baselineUnread, messages: new Map() };
    deferredPeerMessagesByChat.set(chatId, deferred);
  }
  for (const message of messages) {
    deferred.messages.set(message.id, {
      id: message.id,
      authorId: message.authorId,
      createdAt: message.createdAt,
    });
  }
}

export function isAfterChatMessageWatermark(
  messageId: string,
  createdAt: number,
  chat: Chat,
): boolean {
  const idWatermark = chat.lastIncomingMessageId ?? chat.lastMessageId;
  if (idWatermark) {
    try {
      return BigInt(messageId) > BigInt(idWatermark) || createdAt > (chat.lastMessageTime ?? 0);
    } catch {
      // Fall back to timestamps for non-numeric IDs.
    }
  }
  return createdAt > (chat.lastMessageTime ?? 0);
}

export function resolveDeferredPeerMessages(
  messages: Array<Pick<Message, "id" | "authorId" | "createdAt">>,
  chat: Chat,
  baselineUnread = chat.unread,
): { unreadCount: number; lastIncomingMessageId: string | undefined } | undefined {
  if (!chat.lastIncomingMessageId) return undefined;
  const lateMessages = messages.filter((message) =>
    isAfterChatMessageWatermark(message.id, message.createdAt, chat),
  );
  return {
    unreadCount:
      chat.unread < baselineUnread
        ? 0
        : Math.max(0, lateMessages.length - Math.max(0, chat.unread - baselineUnread)),
    lastIncomingMessageId: advanceChatMessageIdWatermark(
      chat.lastIncomingMessageId,
      chat.lastMessageTime,
      lateMessages,
    ),
  };
}

export function advanceChatMessageIdWatermark(
  currentId: string | undefined,
  currentTime: number | undefined,
  incoming: Array<Pick<Message, "id" | "authorId" | "createdAt">>,
): string | undefined {
  const fromPeers = incoming.filter((message) => message.authorId !== "me");
  if (fromPeers.length === 0) return currentId;
  if (
    (!currentId || /^\d+$/.test(currentId)) &&
    fromPeers.every((message) => /^\d+$/.test(message.id))
  ) {
    return fromPeers.reduce((latest, message) => {
      if (!latest) return message.id;
      return BigInt(message.id) > BigInt(latest) ? message.id : latest;
    }, currentId);
  }
  const latest = fromPeers.reduce((a, b) => (a.createdAt >= b.createdAt ? a : b));
  return latest.createdAt > (currentTime ?? 0) ? latest.id : currentId;
}

export function withRestoredPrefs<T extends { id: string; pinned?: boolean; localName?: string }>(
  chat: T,
): T {
  const prefs = getRestoredChatPrefs().get(chat.id);
  if (!prefs) return chat;
  return {
    ...chat,
    pinned: prefs.pinned ?? chat.pinned,
    localName: prefs.localName ?? chat.localName,
  };
}

export function indexReadIntervalsV4(
  intervals: Array<{ readerMid: string; startMessageId: string; endMessageId: string }>,
) {
  const byReader = new Map<string, Array<{ start: bigint; end: bigint }>>();
  for (const interval of intervals) {
    try {
      const rows = byReader.get(interval.readerMid) ?? [];
      rows.push({ start: BigInt(interval.startMessageId), end: BigInt(interval.endMessageId) });
      byReader.set(interval.readerMid, rows);
    } catch {
      /* malformed range */
    }
  }
  const index = new Map<string, { starts: bigint[]; prefixEnds: bigint[] }>();
  for (const [mid, rows] of byReader) {
    rows.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    let maxEnd = -1n;
    const prefixEnds = rows.map((row) => {
      if (row.end > maxEnd) maxEnd = row.end;
      return maxEnd;
    });
    index.set(mid, { starts: rows.map((row) => row.start), prefixEnds });
  }
  return index;
}

export function readersAtMessageV4(
  index: Map<string, { starts: bigint[]; prefixEnds: bigint[] }>,
  messageId: bigint,
): string[] {
  const readers: string[] = [];
  for (const [mid, ranges] of index) {
    let low = 0;
    let high = ranges.starts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (ranges.starts[middle]! <= messageId) low = middle + 1;
      else high = middle;
    }
    if (low > 0 && ranges.prefixEnds[low - 1]! >= messageId) readers.push(mid);
  }
  return readers;
}

/**
 * 既読ウォーターマークをローカルのメッセージへ適用する。
 * DM: 相手が既読した最大メッセージID 以前の自分のメッセージを全て既読化。
 * グループ: メンバーごとのウォーターマークで readBy/readCount を補完。
 * RPC を飛ばさず既存データから導出するため読み込みが高速。
 */
export function applyReadWatermarkLocal(
  chatMessages: Message[],
  selfMid: string | undefined,
  cache: {
    peerReadUpTo?: string;
    memberWatermarks?: Array<{ mid: string; upTo: string }>;
    readSnapshotV4?: {
      version: number;
      observedAt: string;
      stale: boolean;
      intervals: Array<{ readerMid: string; startMessageId: string; endMessageId: string }>;
    };
  },
  force: boolean,
): Map<string, Partial<Message>> | null {
  let changed = false;
  const patches = new Map<string, Partial<Message>>();

  if (cache.readSnapshotV4 && !cache.readSnapshotV4.stale) {
    const chatId = chatMessages[0]?.chatId ?? "";
    const index = indexReadIntervalsV4(cache.readSnapshotV4.intervals);
    for (const message of chatMessages) {
      if (
        message.authorId !== "me" ||
        message.id.startsWith("pending_") ||
        message.messageState.startsWith("revoked") ||
        (message.status !== "sent" && message.status !== "read")
      )
        continue;
      let messageId: bigint;
      try {
        messageId = BigInt(message.id);
      } catch {
        continue;
      }
      const readBy = readersAtMessageV4(index, messageId).filter((mid) =>
        chatId.startsWith("u") ? mid === chatId : mid !== selfMid,
      );
      // 既読は後から巻き戻らない: exact intervals はサーバが保持する窓に限られるため、
      // 範囲に読者が居ないメッセージの既存既読状態を弱めないよう単調にマージする。
      if (chatId.startsWith("u")) {
        if (readBy.length > 0 && (!message.read || message.status !== "read")) {
          patches.set(message.id, { read: true, status: "read" });
          changed = true;
        }
        continue;
      }
      const mergedReadBy = [...new Set([...(message.readBy ?? []), ...readBy])];
      const readCount = Math.max(message.readCount ?? 0, mergedReadBy.length);
      const read = message.read || mergedReadBy.length > 0;
      const sameReaders =
        (message.readBy?.length ?? 0) === mergedReadBy.length &&
        mergedReadBy.every((mid) => message.readBy?.includes(mid));
      if (
        message.read !== read ||
        message.status !== (read ? "read" : "sent") ||
        (message.readCount ?? 0) !== readCount ||
        !sameReaders
      ) {
        patches.set(message.id, {
          read,
          status: read ? "read" : "sent",
          readBy: mergedReadBy,
          readCount,
        });
        changed = true;
      }
    }
    return changed ? patches : null;
  }

  if (cache.peerReadUpTo) {
    let upToN: bigint;
    try {
      upToN = BigInt(cache.peerReadUpTo);
    } catch {
      upToN = 0n;
    }
    for (const m of chatMessages) {
      if (m.authorId !== "me" || m.read) continue;
      let idN: bigint;
      try {
        idN = BigInt(m.id);
      } catch {
        continue;
      }
      // 相手の最終既読地点より前の自分のメッセージは既読
      if (idN <= upToN) {
        patches.set(m.id, { read: true, status: "read" });
        changed = true;
      }
    }
  }

  if (cache.memberWatermarks?.length) {
    for (const m of chatMessages) {
      if (m.authorId !== "me") continue;
      let idN: bigint;
      try {
        idN = BigInt(m.id);
      } catch {
        continue;
      }
      const readers = cache.memberWatermarks.filter((w) => {
        try {
          return BigInt(w.upTo) >= idN;
        } catch {
          return false;
        }
      });
      if (readers.length === 0) continue;
      const readBy = readers.map((w) => w.mid);
      const readCount = readBy.length;
      const prevReadBy = m.readBy ?? [];
      const prevReadCount = m.readCount ?? 0;
      // 既知の既読者より少なくならない範囲で補完（force 時は上書き）
      const nextReadBy = [...new Set([...prevReadBy, ...readBy])];
      if (force || readCount > prevReadCount || (readBy.length > 0 && prevReadBy.length === 0)) {
        patches.set(m.id, {
          read: true,
          status: "read",
          readBy: nextReadBy,
          readCount: Math.max(prevReadCount, readCount),
        });
        changed = true;
      }
    }
  }

  return changed ? patches : null;
}

export function mergeReadWatermarks(
  current:
    | {
        peerReadUpTo?: string;
        memberWatermarks?: Array<{ mid: string; upTo: string }>;
        readSnapshotV4?: {
          version: number;
          observedAt: string;
          stale: boolean;
          intervals: Array<{
            readerMid: string;
            startMessageId: string;
            endMessageId: string;
            startTime?: string;
            endTime?: string;
          }>;
        };
      }
    | undefined,
  incoming: {
    peerReadUpTo?: string;
    memberReadWatermarks?: Array<{ mid: string; upTo: string }>;
    readSnapshotV4?: {
      version: number;
      observedAt: string;
      stale: boolean;
      intervals: Array<{
        readerMid: string;
        startMessageId: string;
        endMessageId: string;
        startTime?: string;
        endTime?: string;
      }>;
    };
  },
) {
  const maxId = (left?: string, right?: string) => {
    if (!left) return right;
    if (!right) return left;
    try {
      return BigInt(left) >= BigInt(right) ? left : right;
    } catch {
      return right;
    }
  };
  const members = new Map((current?.memberWatermarks ?? []).map((item) => [item.mid, item.upTo]));
  for (const item of incoming.memberReadWatermarks ?? []) {
    members.set(item.mid, maxId(members.get(item.mid), item.upTo)!);
  }
  return {
    ...(maxId(current?.peerReadUpTo, incoming.peerReadUpTo)
      ? { peerReadUpTo: maxId(current?.peerReadUpTo, incoming.peerReadUpTo) }
      : {}),
    ...(members.size
      ? { memberWatermarks: [...members].map(([mid, upTo]) => ({ mid, upTo })) }
      : {}),
    ...(incoming.readSnapshotV4 &&
    (!current?.readSnapshotV4 || incoming.readSnapshotV4.version >= current.readSnapshotV4.version)
      ? { readSnapshotV4: incoming.readSnapshotV4 }
      : current?.readSnapshotV4
        ? { readSnapshotV4: current.readSnapshotV4 }
        : {}),
  };
}
