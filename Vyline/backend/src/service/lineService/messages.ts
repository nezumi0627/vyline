/**
 * lineService/messages.ts — メッセージ取得と写像。
 * raw → Message 変換、メッセージログ、fetchMessages 系。
 */

import { createHash } from "node:crypto";
import type { Message, MessageReaction, MessageContentMeta } from "@vyline/types";
import { enqueueTalkRpcBackground, runTalkFetchUrgent } from "../../line/clientManager.js";
import { vylineGetGroup } from "../../storage/vylineCache.js";
import { getReadSnapshotV4, readRangesFromSnapshotV4 } from "../../storage/readEngineV4.js";
import {
  prepareGroupKeysForMessages,
  ensureGroupKeyById,
  groupKeyIdFromMessage,
  patchGroupKeyLookup,
  prefetchDmPeerKeysForMessages,
} from "@vyline/protocol";
import {
  getStoredChats,
  getStoredMessages,
  upsertMessages,
  compareMessagesNewestFirst,
} from "../../storage/chatStore.js";
import type { MessageLogEntry } from "../../storage/messageLog.js";
import { appendMessageLog } from "../../storage/messageLog.js";
import { isTimeoutError, log, requireClient, resolveMyMid, withTimeout } from "./runtime.js";
import { TtlCache } from "./cache.js";
import {
  decryptE2EEMessageSafe,
  ensureE2EEIdentityCached,
  ensureGroupE2EEKey,
  isDecryptRetryPoisoned,
} from "./e2ee.js";
import {
  DELTA_RPC_TIMEOUT_MS,
  MESSAGE_BOXES_TIMEOUT_MS,
  TALK_FETCH_TIMEOUT_MS,
  boxCursorCache,
  boxCursorMiss,
  fetchMessageBoxesCached,
  fetchPreviousMessagesRpc,
} from "./chatCache.js";
import { fetchChatMemberMids, fetchContactProfile } from "./contacts.js";
import { applyReadReceiptsToMessages, fetchReadRanges, readRangeBgAt } from "./readReceipts.js";

/** contentMetadata を string map に正規化（FLEX_JSON が object のとき stringify） */
function normalizeContentMetadata(meta: unknown): MessageContentMeta | null {
  if (!meta || typeof meta !== "object") return null;
  const out: MessageContentMeta = {};
  for (const [k, v] of Object.entries(meta as Record<string, unknown>)) {
    if (v == null) continue;
    if (typeof v === "string") out[k] = v;
    else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
    else {
      try {
        out[k] = JSON.stringify(v);
      } catch {
        out[k] = String(v);
      }
    }
  }
  return out;
}

/** 復号済み Thrift メッセージ → API Message */
export function mapDecodedRawToMessage(msg: Record<string, unknown>, myMid: string): Message {
  const hasChunks = Array.isArray(msg.chunks) && msg.chunks.length > 0;
  const rawText = msg.text;
  const text = typeof rawText === "string" ? rawText : rawText == null ? null : String(rawText);
  const contentType = String(msg.contentType);
  const meta = normalizeContentMetadata(msg.contentMetadata);
  const failedE2EE = hasChunks && !text && (contentType === "NONE" || contentType === "0");

  let normalizedType = failedE2EE ? "E2EE_UNAVAILABLE" : contentType;
  let normalizedText = failedE2EE ? null : text;

  if (!failedE2EE) {
    const unsentMeta =
      Boolean(meta?.UNSENT) ||
      Boolean(meta?.UNSEND) ||
      String(meta?.REPLACE ?? "")
        .toUpperCase()
        .includes("UNSEND");
    const unsentEmpty =
      !text &&
      !hasChunks &&
      (contentType === "NONE" || contentType === "0") &&
      !meta?.STKID &&
      !meta?.OID &&
      !meta?.DOWNLOAD_URL &&
      !meta?.SID;
    if (unsentMeta || unsentEmpty) {
      normalizedType = "UNSENT";
      normalizedText = null;
    }
  }

  const readCount =
    msg.readCount != null && Number.isFinite(Number(msg.readCount))
      ? Number(msg.readCount)
      : (msg as Record<string, unknown>)[23] != null &&
          Number.isFinite(Number((msg as Record<string, unknown>)[23]))
        ? Number((msg as Record<string, unknown>)[23])
        : undefined;

  const out: Message = {
    id: String(msg.id),
    from: String(msg.from),
    to: String(msg.to),
    text: normalizedText,
    contentType: normalizedType,
    createdTime: Number(msg.createdTime),
    isMyMessage: String(msg.from) === myMid,
    contentMetadata: meta ?? null,
  };
  if (readCount != null) out.readCount = readCount;
  if (msg.relatedMessageId) out.relatedMessageId = String(msg.relatedMessageId);
  // 動くスタンプ: contentMetadata.STKOPT="A" で判定（animation URL の存在と一致）
  if (meta?.STKOPT === "A") out.stickerAnimated = true;
  // くっつきスタンプ: スタンプに位置固定マーカーがある場合（プロトコル未確定のため保守的に判定）
  if (
    meta?.STKSTICKER !== undefined ||
    meta?.STICKER_STICKY !== undefined ||
    meta?.STK_ATTACH !== undefined
  ) {
    out.stickerSticky = true;
  }

  // 絵文字リアクション（Thrift Reaction[] → 簡略形）
  // raw に reactions 配列がある場合は集合そのものが提供された意味になるため、
  // 空配列も明示して返す。空をキーごと落とすと #497 のマージガードが「未提供」と
  // 判断して古いリアクションを残し続ける。キー欠落は未提供のままにする。
  if (Array.isArray(msg.reactions)) {
    const reactions: MessageReaction[] = [];
    for (const r of msg.reactions as Array<Record<string, unknown>>) {
      const fromMid = String(r.fromUserMid ?? "");
      const rawType = (r.reactionType as Record<string, unknown> | undefined)
        ?.predefinedReactionType;
      const type = Number(rawType);
      if (!fromMid || !Number.isFinite(type)) continue;
      const at = Number(r.atMillis);
      reactions.push({
        fromMid,
        atMillis: Number.isFinite(at) ? at : Number(msg.createdTime),
        type,
      });
    }
    out.reactions = reactions;
  }
  return out;
}

/**
 * 復号できたメッセージの結果を、メッセージ ID と暗号文 (chunks) の組で覚えておく。
 * 同じ暗号文は同じ平文になるため、同じ履歴を取得し直しても鍵の準備と復号をしない。
 * 既読数やリアクションは復号で変わらないため、取得し直した raw の値をそのまま使う。
 */
const decryptedMessageCache = new TtlCache<Record<string, unknown>>({
  ttlMs: null,
  maxSize: 4_096,
});

function hasChunks(message: Record<string, unknown>): boolean {
  return Array.isArray(message.chunks) && message.chunks.length > 0;
}

/** キーには raw の種別とメタデータも入れ、どちらかが変わったら復号し直す */
function decryptedMessageCacheKey(
  accountId: string,
  chatMid: string,
  message: Record<string, unknown>,
): string | null {
  if (message.id == null || !Array.isArray(message.chunks)) return null;
  const hash = createHash("sha256");
  for (const chunk of message.chunks as unknown[]) {
    let bytes: Uint8Array;
    if (typeof chunk === "string") bytes = Buffer.from(chunk, "utf-8");
    else if (chunk instanceof Uint8Array) bytes = chunk;
    else return null;
    hash.update(`${bytes.length}:`);
    hash.update(bytes);
  }
  try {
    hash.update(`${String(message.contentType ?? "")}:`);
    hash.update(JSON.stringify(message.contentMetadata ?? null));
  } catch {
    return null;
  }
  return `${accountId}:${chatMid}:${String(message.id)}:${hash.digest("base64url")}`;
}

/** 復号で変わったフィールドだけを取り出す (本文・種別・メタデータは必ず含める) */
function decryptedFields(
  before: Record<string, unknown>,
  result: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(result)) {
    if (value !== before[key]) out[key] = value;
  }
  out.text = result.text;
  out.contentType = result.contentType;
  const meta = result.contentMetadata;
  out.contentMetadata = meta && typeof meta === "object" ? { ...meta } : meta;
  return out;
}

/** キャッシュから返すときは、呼び出し側が書き換えても残らないようメタデータを複製する */
function withDecryptedFields(
  message: Record<string, unknown>,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  const meta = fields.contentMetadata;
  return {
    ...message,
    ...fields,
    contentMetadata: meta && typeof meta === "object" ? { ...meta } : meta,
  };
}

/** Prepare E2EE keys and decrypt a batch from live history or a local Desktop restore. */
export async function decryptMessageBatchWithKeys(
  accountId: string,
  chatMid: string,
  rawMessages: Array<Record<string, unknown>>,
  opts?: { prepareIdentity?: boolean; prepareGroupKey?: boolean; myMid?: string },
): Promise<Array<Record<string, unknown>>> {
  const decoded = [...rawMessages];
  const cacheKeys = rawMessages.map((message) =>
    hasChunks(message) ? decryptedMessageCacheKey(accountId, chatMid, message) : null,
  );
  rawMessages.forEach((message, index) => {
    const key = cacheKeys[index];
    const fields = key ? decryptedMessageCache.get(key) : undefined;
    if (!key || !fields) return;
    decoded[index] = withDecryptedFields(message, fields);
    // 読んだものを最新へ並べ直し、よく開くトークの履歴を押し出さない
    decryptedMessageCache.set(key, fields);
  });
  // 鍵の準備と復号は、まだ復号していないメッセージだけを対象にする
  const withChunks = rawMessages.filter(
    (message, index) => hasChunks(message) && decoded[index] === message,
  );
  const isGroupChat = chatMid.startsWith("c") || chatMid.startsWith("r");
  const prepareIdentity = opts?.prepareIdentity !== false;
  const prepareGroupKey = opts?.prepareGroupKey !== false && isGroupChat;
  if (withChunks.length === 0 && !prepareIdentity && !prepareGroupKey) return decoded;

  const client = requireClient(accountId);
  const myMid = opts?.myMid ?? (withChunks.length > 0 ? await resolveMyMid(client, accountId) : "");

  if (prepareIdentity) {
    try {
      await ensureE2EEIdentityCached(client, accountId);
    } catch (err) {
      log.warn(
        { accountId, errorType: err instanceof Error ? err.name : "unknown" },
        "E2EE identity ensure failed during message decrypt",
      );
    }
  }

  if (isGroupChat) {
    if (prepareGroupKey) {
      try {
        await ensureGroupE2EEKey(client, accountId, chatMid);
        if (withChunks.length > 0) {
          const prep = await prepareGroupKeysForMessages(client, chatMid, withChunks);
          if (prep.prepared > 0 || prep.failed > 0) {
            log.info({ accountId, chatMid, ...prep }, "message batch group keys prepared");
          }
        }
      } catch (err) {
        log.warn(
          { accountId, chatMid, errorType: err instanceof Error ? err.name : "unknown" },
          "message batch group key preparation failed",
        );
      }
    }
  } else if (withChunks.length > 0) {
    try {
      await prefetchDmPeerKeysForMessages(
        client,
        myMid,
        withChunks as Array<{ from?: unknown; to?: unknown; chunks?: unknown[] }>,
      );
    } catch (err) {
      log.warn(
        { accountId, chatMid, errorType: err instanceof Error ? err.name : "unknown" },
        "message batch peer key preparation failed",
      );
    }
  }

  try {
    patchGroupKeyLookup(client);
  } catch {
    /* decryption reports the per-message failure */
  }

  // 復号は同時実行数を絞り、バッチ全体に時間上限を設ける。復号できない履歴
  // （他端末の鍵宛など）が大量にあるチャットで無制限に並行実行すると、鍵取得
  // RPC が回線を占有し、取得全体が数分単位で詰まって送信まで巻き込む。
  // 上限超過分は未復号のまま返し、次回取得（ポイズン TTL 経過後など）に委ねる。
  const DECRYPT_BATCH_CONCURRENCY = 4;
  const DECRYPT_BATCH_BUDGET_MS = 25_000;
  let failedCount = 0;
  const batchStartedAt = Date.now();
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(DECRYPT_BATCH_CONCURRENCY, rawMessages.length) },
    async () => {
      for (;;) {
        const index = cursor++;
        if (index >= rawMessages.length) return;
        const message = rawMessages[index];
        if (!message) continue;
        if (!hasChunks(message) || decoded[index] !== message) continue;
        if (isDecryptRetryPoisoned(accountId, chatMid, message)) {
          // フルリトライまで失敗した鍵ペア。鍵取得ごと即座に諦める。
          failedCount++;
          continue;
        }
        if (Date.now() - batchStartedAt > DECRYPT_BATCH_BUDGET_MS) {
          failedCount++;
          continue;
        }
        try {
          const groupKeyId = groupKeyIdFromMessage(message);
          if (groupKeyId != null && isGroupChat) {
            await ensureGroupKeyById(client, chatMid, groupKeyId);
          }
        } catch {
          /* the decrypt path can still use a cached key */
        }
        try {
          const before = { ...message };
          const result = await decryptE2EEMessageSafe(client, accountId, chatMid, message);
          if (result === message) failedCount++;
          else {
            decoded[index] = result;
            // protocol へのフォールバックは NONE・LOCATION 以外を復号せずに返すため、本文か位置情報が
            // 変わったときだけ覚える。覚えなければ次の取得でまた復号を試す
            const key = cacheKeys[index];
            const decrypted = result.text !== before.text || result.location !== before.location;
            if (key && decrypted) {
              decryptedMessageCache.set(key, decryptedFields(before, result));
            }
          }
        } catch (err) {
          failedCount++;
          log.debug(
            {
              accountId,
              chatMid,
              messageId: String(message.id ?? ""),
              errorType: err instanceof Error ? err.name : "unknown",
            },
            "message batch decrypt failed",
          );
        }
      }
    },
  );
  await Promise.all(workers);
  if (failedCount > 0) {
    log.warn({ accountId, chatMid, count: failedCount }, "messages could not be decrypted");
  }
  return decoded;
}

export function chatMidFromRaw(msg: Record<string, unknown>, myMid: string): string {
  const from = String(msg.from ?? "");
  const to = String(msg.to ?? "");
  if (to.startsWith("c") || to.startsWith("r")) return to;
  return from === myMid ? to : from;
}

const CHAT_NAME_CACHE_TTL_MS = 60_000;

/** チャット名をローカルキャッシュから解決（log 用・RPC はしない）。undefined は「見つからなかった」の negative cache */
const chatNameCache = new TtlCache<{ name: string | undefined }>({
  ttlMs: CHAT_NAME_CACHE_TTL_MS,
  maxSize: 1_024,
});

async function resolveChatNameCached(
  accountId: string,
  chatMid: string,
): Promise<string | undefined> {
  const cacheKey = `${accountId}:${chatMid}`;
  const cached = chatNameCache.freshEntry(cacheKey);
  if (cached) return cached.value.name;
  let name: string | undefined;
  try {
    const chats = await getStoredChats(accountId);
    const chat = chats.find((c) => c.mid === chatMid);
    if (chat?.name) name = chat.name;
    if (!name && (chatMid.startsWith("c") || chatMid.startsWith("r"))) {
      const group = await vylineGetGroup(accountId, chatMid);
      if (group?.name) name = group.name;
    }
  } catch {
    /* log は best-effort */
  }
  chatNameCache.set(cacheKey, { name });
  return name;
}

/** Message → 詳細ログエントリ生成（メディア情報も含む） */
function buildMessageLogEntry(
  accountId: string,
  chatMid: string,
  message: Message,
  senderName?: string,
): MessageLogEntry {
  const meta = message.contentMetadata ?? {};
  const kind: "message" | "announcement" =
    message.contentType === "CHATEVENT" || meta.eventType ? "announcement" : "message";
  const media: MessageLogEntry["media"] | undefined = (() => {
    const t = message.contentType;
    if (t === "IMAGE" || t === "VIDEO" || t === "AUDIO" || t === "FILE") {
      return {
        contentType: t,
        mediaId: message.id,
        ...(meta.attachmentName ? { attachmentName: meta.attachmentName } : {}),
        ...(meta.DURATION ? { durationMillis: Number(meta.DURATION) } : {}),
        ...(meta.fileSize ? { fileSize: Number(meta.fileSize) } : {}),
      };
    }
    if (t === "STICKER") {
      return {
        contentType: t,
        ...(meta.STKID ? { stickerId: meta.STKID } : {}),
        ...(meta.STKPKGID ? { packageId: meta.STKPKGID } : {}),
      };
    }
    return undefined;
  })();
  return {
    ts: new Date(message.createdTime).toISOString(),
    tsMillis: message.createdTime,
    accountId,
    kind,
    direction: message.isMyMessage ? "out" : "in",
    chatMid,
    messageId: message.id,
    senderMid: message.from,
    ...(senderName ? { senderName } : {}),
    contentType: message.contentType,
    // 本文は message-log に書き込まない（復号済み平文の永続化を避ける）。
    // メタデータのみ。旧エントリの text 読み取り互換は messageLog 側に残す。
    ...(media ? { media } : {}),
    ...(meta.eventType || message.contentType === "CHATEVENT"
      ? { locKey: meta.eventType ?? "CHATEVENT" }
      : {}),
  };
}

/** 非同期でチャット名解決 → ログ追記（失敗しても無視） */
export function logMessageAsync(accountId: string, chatMid: string, message: Message): void {
  void (async () => {
    try {
      const name = await resolveChatNameCached(accountId, chatMid);
      await appendMessageLog(buildMessageLogEntry(accountId, chatMid, message, name));
    } catch {
      /* best-effort */
    }
  })();
}

/** afterMessageId より新しいメッセージのみ（軽量 delta — 既読・鍵準備省略） */
export async function fetchMessagesSince(
  accountId: string,
  chatMid: string,
  afterMessageId: string,
  limit = 15,
): Promise<Message[]> {
  // ローカルキャッシュに新しければ RPC しない（Push を殺さない）
  try {
    const local = await getStoredMessages(accountId, chatMid, limit);
    const after = BigInt(afterMessageId);
    const newer = local.filter((m) => {
      try {
        return BigInt(m.id) > after;
      } catch {
        return false;
      }
    });
    if (newer.length > 0) return newer;
  } catch {
    /* fall through */
  }

  // delta は Push を切らず background キューで短タイムアウト
  return enqueueTalkRpcBackground(accountId, async () => {
    try {
      const batch = await fetchMessagesInner(accountId, chatMid, limit, {
        lite: true,
        delta: true,
        deltaAfterId: afterMessageId,
      });
      try {
        const after = BigInt(afterMessageId);
        // 新しいメッセージ + 既存メッセージへのリアクション更新（reactions を持つもの）を通す
        return batch.filter((m) => {
          try {
            if (BigInt(m.id) > after) return true;
          } catch {
            return true;
          }
          return (m.reactions?.length ?? 0) > 0;
        });
      } catch {
        return batch;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout =
        msg.includes("timed out") ||
        msg.includes("TimeoutError") ||
        (err instanceof Error && err.name === "TimeoutError");
      if (isTimeout) {
        log.debug({ accountId, chatMid, afterMessageId, err: msg }, "delta fetch timed out");
        return [];
      }
      throw err;
    }
  });
}

/** メッセージ履歴取得 (E2EE 対応)。before* 指定でより古いページを取得 */
export async function fetchMessages(
  accountId: string,
  chatMid: string,
  limit: number,
  opts?: {
    beforeMessageId?: string;
    beforeDeliveredTime?: number;
    lite?: boolean;
    delta?: boolean;
    force?: boolean;
    localOnly?: boolean;
  },
): Promise<Message[]> {
  const isPagination = Boolean(opts?.beforeMessageId);
  const isSpecial = opts?.lite || opts?.delta;

  if (opts?.localOnly) {
    const localOptions = {
      ...(opts.beforeMessageId ? { beforeMessageId: opts.beforeMessageId } : {}),
      ...(opts.beforeDeliveredTime != null
        ? { beforeDeliveredTime: opts.beforeDeliveredTime }
        : {}),
    };
    return getStoredMessages(accountId, chatMid, limit, localOptions);
  }

  if (opts?.beforeMessageId && !/^\d+$/.test(opts.beforeMessageId)) {
    // LINE message IDs are numeric for server pagination. Keep locally stored pending
    // messages usable as anchors without passing an invalid cursor to BigInt().
    return getStoredMessages(accountId, chatMid, limit, {
      beforeMessageId: opts.beforeMessageId,
      ...(opts.beforeDeliveredTime != null
        ? { beforeDeliveredTime: opts.beforeDeliveredTime }
        : {}),
    });
  }

  if (!opts?.force && !isPagination && !isSpecial) {
    const local = await getStoredMessages(accountId, chatMid, limit);
    if (local.length > 0) {
      // local-first は本当に local-only にする。表示要求に便乗した履歴RPCは発火させない。
      // 新着は push / delta、明示同期は force 経路が担当する。
      return local;
    }
  }

  return runTalkFetchUrgent(accountId, () => fetchMessagesInner(accountId, chatMid, limit, opts));
}

export async function fetchMessagesInner(
  accountId: string,
  chatMid: string,
  limit: number,
  opts?: {
    beforeMessageId?: string;
    beforeDeliveredTime?: number;
    lite?: boolean;
    delta?: boolean;
    /** delta 用: afterMessageId 既知の場合は getMessageBoxes を飛ばして合成カーソルで最新を取得 */
    deltaAfterId?: string;
  },
): Promise<Message[]> {
  const client = requireClient(accountId);
  const t0 = Date.now();
  const timings: string[] = [];
  const mark = (label: string) => timings.push(`${label}=${Date.now() - t0}ms`);

  // messageBoxId は通常 chatMid と同じ。ページング時は getMessageBoxes を省略して高速化
  let endMessageId: any;
  let boxId = chatMid;

  if (opts?.deltaAfterId) {
    // delta は「最新 N 件」を取得して after でフィルタするため、
    // getMessageBoxes によるカーソル解決を省略して合成カーソルで即座に取る（リアクション高速化）
    // LINE messageId は時刻由来の数値（ミリ秒 × 1000）である前提。
    boxId = chatMid;
    endMessageId = {
      messageId: BigInt(Date.now()) * 1000n,
      deliveredTime: BigInt(Date.now()),
    };
  } else if (opts?.beforeMessageId) {
    endMessageId = {
      messageId: BigInt(opts.beforeMessageId),
      deliveredTime: BigInt(
        opts.beforeDeliveredTime != null && opts.beforeDeliveredTime > 0
          ? opts.beforeDeliveredTime
          : 0,
      ),
    };
  } else {
    const cacheKey = `${accountId}:${chatMid}`;
    const missAt = boxCursorMiss.has(cacheKey);
    if (missAt) {
      // 最近空ボックスだった — getMessageBoxes をスキップして chatMid で合成カーソル
      // LINE messageId は時刻由来の数値（ミリ秒 × 1000）である前提。
      boxId = chatMid;
      endMessageId = {
        messageId: BigInt(Date.now()) * 1000n,
        deliveredTime: BigInt(Date.now()),
      };
    } else {
      const cachedBox = boxCursorCache.get(cacheKey);
      if (cachedBox) {
        endMessageId = cachedBox.endMessageId;
        mark("boxCursorCache");
      } else {
        let messageBoxes: any[] = [];
        try {
          messageBoxes = await withTimeout(
            fetchMessageBoxesCached(accountId, client),
            MESSAGE_BOXES_TIMEOUT_MS,
            "getMessageBoxes",
          );
          mark("messageBoxes");
        } catch (err) {
          // getMessageBoxes が遅い/失敗しても表示を空にしない — chatMid を boxId にして最新を取る
          log.debug(
            { accountId, chatMid, err: err instanceof Error ? err.message : String(err) },
            "getMessageBoxes slow/failed — using chatMid as boxId",
          );
          messageBoxes = [];
        }
        const box = messageBoxes.find((b: { id: string }) => b.id === chatMid);
        if (box) {
          endMessageId = (box as { lastDeliveredMessageId?: unknown }).lastDeliveredMessageId;
          boxCursorCache.set(cacheKey, { endMessageId });
        } else {
          boxCursorMiss.set(cacheKey, true);
          // box が無い/取得失敗でも chatMid を boxId にした合成カーソルで最新を取得（空表示を防ぐ）
          boxId = chatMid;
          endMessageId = {
            messageId: BigInt(Date.now()) * 1000n,
            deliveredTime: BigInt(Date.now()),
          };
        }
      }
    }
  }

  let rawMessages: unknown[];
  try {
    rawMessages = await fetchPreviousMessagesRpc(
      client,
      boxId,
      endMessageId,
      limit,
      opts?.delta ? DELTA_RPC_TIMEOUT_MS : TALK_FETCH_TIMEOUT_MS,
    );
    mark("rpc");
  } catch (err) {
    if (isTimeoutError(err)) {
      const cached = await getStoredMessages(accountId, chatMid, limit);
      if (cached.length > 0) {
        log.warn(
          { accountId, chatMid, count: cached.length },
          "message fetch timed out — returning cache",
        );
        return cached;
      }
    }
    throw err;
  }

  const myMid = await resolveMyMid(client, accountId);
  const decoded = await decryptMessageBatchWithKeys(
    accountId,
    chatMid,
    rawMessages as unknown as Array<Record<string, unknown>>,
    {
      prepareIdentity: !opts?.lite,
      prepareGroupKey: !opts?.lite && !opts?.delta,
      myMid,
    },
  );

  const messages: Message[] = decoded.map((msg) => mapDecodedRawToMessage(msg, myMid));

  // 既読: DM は seen、グループ/ルームは readCount + readBy（lite delta では省略）
  // getMessageReadRange は遅いのでメッセージ表示をブロックしない（キャッシュ即時適用 → 裏で更新）
  if (!opts?.lite && !opts?.delta) {
    try {
      const cached = readRangesFromSnapshotV4(chatMid, getReadSnapshotV4(accountId, chatMid));
      applyReadReceiptsToMessages(messages, cached, chatMid, myMid);
    } catch (err) {
      log.debug({ accountId, chatMid, err }, "attach cached read receipts failed");
    }
    const bgKey = `${accountId}:${chatMid}`;
    if (!readRangeBgAt.has(bgKey)) {
      readRangeBgAt.set(bgKey, true);
      void (async () => {
        try {
          const ranges = await fetchReadRanges(accountId, chatMid, { force: true });
          applyReadReceiptsToMessages(messages, ranges, chatMid, myMid);
          // バックグラウンド取得結果も必ずアカウント別 chatdb に保存する。
          await upsertMessages(
            accountId,
            chatMid,
            messages.map((m) => ({ ...m, chatMid, savedAt: new Date().toISOString() })),
          );
          if (chatMid.startsWith("c") || chatMid.startsWith("r")) {
            const readerMids = new Set<string>();
            for (const m of messages) {
              for (const mid of m.readBy ?? []) readerMids.add(mid);
            }
            const memberMids = await fetchChatMemberMids(accountId, chatMid);
            for (const mid of memberMids) readerMids.add(mid);
            await Promise.allSettled(
              [...readerMids].slice(0, 40).map((mid) => fetchContactProfile(accountId, mid)),
            );
          }
        } catch (err) {
          log.debug({ accountId, chatMid, err }, "attach read receipts (bg) failed");
        }
      })();
    }
  }

  await upsertMessages(
    accountId,
    chatMid,
    messages.map((m) => ({ ...m, chatMid, savedAt: new Date().toISOString() })),
  );
  for (const m of messages) logMessageAsync(accountId, chatMid, m);

  // messageBox カーソル遅延で送信直後の行がネット結果に無いことがある。
  // upsert 済みローカルとマージした一覧を返す（表示から消えないように）。
  const pageCursor = opts?.beforeMessageId
    ? {
        beforeMessageId: opts.beforeMessageId,
        ...(opts.beforeDeliveredTime != null
          ? { beforeDeliveredTime: opts.beforeDeliveredTime }
          : {}),
      }
    : undefined;
  const merged = await getStoredMessages(
    accountId,
    chatMid,
    Math.max(limit, messages.length),
    pageCursor,
  );
  const byId = new Map<string, Message>();
  for (const m of merged) byId.set(m.id, m);
  for (const m of messages) {
    const prev = byId.get(m.id);
    const combined = prev ? { ...prev, ...m } : m;
    if (prev?.history?.length && !combined.history?.length) {
      combined.history = prev.history;
    }
    byId.set(m.id, combined);
  }
  const out = [...byId.values()].sort(compareMessagesNewestFirst).slice(0, limit);

  log.debug(
    {
      accountId,
      chatMid,
      count: out.length,
      network: messages.length,
      before: opts?.beforeMessageId ?? null,
    },
    "messages fetched",
  );
  mark("done");
  log.info(
    { accountId, chatMid, timings: timings.join(" "), total: Date.now() - t0 },
    "TT-msg-fetch-timing",
  );
  return out;
}
