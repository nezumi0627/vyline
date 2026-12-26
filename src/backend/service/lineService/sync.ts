/**
 * lineService/sync.ts — fetchOps 同期ループ。
 * 受信 operation の処理、pollTalkEvents、アカウント索引。
 */

import { processOperationBatch } from "../../line/operationBatch.js";
import type { TalkPollEventPayload, TalkPollEvent } from "../../line/talkEventBuffer.js";

import {
  drainTalkEvents,
  pushTalkEvent,
  pushTalkEventAtSequence,
  restoreTalkEventBuffer,
  clearTalkEvents,
} from "../../line/talkEventBuffer.js";

// SSE push 窓口。BFF ルートはバッファを直接触らずここ経由で購読する。
export { subscribeTalkEventSeqs, talkEventBufferSeq } from "../../line/talkEventBuffer.js";
import { isReadOperationType, isReceiveMessageOperationType } from "../talkOperationTypes.js";
import {
  normalizeIncomingCall,
  rememberIncomingCall,
  finishIncomingCall,
} from "../../call/incomingCallRegistry.js";
import {
  getTalkEventOutbox,
  filterLocallyDeletedMessages,
  upsertMessages,
  markMessageRevoked,
} from "../../storage/chatStore.js";
import { dispatchInstalledPluginMessage } from "../../line/pluginPlatform.js";
import { notifyNewMessage } from "../../push/notify.js";
import { resolvePushDisplay } from "../../push/pushDisplay.js";
import {
  isOpQuarantined,
  noteOpFailure,
  noteOpSuccess,
  opKeyOf,
  OPS_POISON_THRESHOLD,
} from "./opQuarantine.js";
import { log, requireClient, resolveMyMid } from "./runtime.js";
import { decryptE2EEMessageSafe } from "./e2ee.js";
import { invalidateBoxCursorCache } from "./chatCache.js";
import { fetchContactsBatch } from "./contacts.js";
import { fetchChats } from "./chats.js";
import {
  chatMidFromRaw,
  fetchMessages,
  logMessageAsync,
  mapDecodedRawToMessage,
} from "./messages.js";

type ReactionRefetchState = {
  /** 再取得の対象メッセージ ID（op の param1）。取得開始時にスナップショットする。 */
  messageIds: Set<string>;
  /** デバウンス待機中のタイマー。 */
  timer: ReturnType<typeof setTimeout> | undefined;
  /** 再取得の RPC が実行中かどうか。 */
  fetching: boolean;
  /** 実行中に新しいリアクション op が届いたかどうか。 */
  dirty: boolean;
};

const reactionRefetchStates = new Map<string, ReactionRefetchState>();

/** 1 回の再取得で読む件数（最新ページ）。対象が古い場合はページを遡る。 */
const REACTION_REFETCH_PAGE_SIZE = 50;
/** 対象メッセージを探して遡る追加ページ数の上限。 */
const REACTION_REFETCH_MAX_EXTRA_PAGES = 4;

/**
 * リアクション op は保存へ直接書き込まれないため、対象チャットを履歴取得し直して
 * リアクション集合ごと upsert する（raw が集合の完全性を保証する）。
 * 連続する op はチャット単位で1回の再取得にまとめる（1.5s デバウンス）。
 * 対象メッセージが最新ページに無い場合は、そのメッセージを含むページまで遡る。
 * 取得中に届いた op は捨てず、完了後に再取得する。
 */
function scheduleReactionRefetch(accountId: string, chatMid: string, messageId?: string): void {
  const key = `${accountId}:${chatMid}`;
  let state = reactionRefetchStates.get(key);
  if (!state) {
    state = { messageIds: new Set(), timer: undefined, fetching: false, dirty: false };
    reactionRefetchStates.set(key, state);
  }
  if (messageId) state.messageIds.add(messageId);
  if (state.fetching) {
    // 取得中の op は今回の取得に間に合わない可能性があるため、完了後に再取得する。
    state.dirty = true;
    return;
  }
  if (state.timer) return;
  state.timer = setTimeout(() => {
    const current = reactionRefetchStates.get(key);
    if (current) current.timer = undefined;
    void runReactionRefetch(accountId, chatMid);
  }, 1500);
  state.timer.unref?.();
}

async function runReactionRefetch(accountId: string, chatMid: string): Promise<void> {
  const key = `${accountId}:${chatMid}`;
  const state = reactionRefetchStates.get(key);
  if (!state) return;
  state.fetching = true;
  const targets = new Set(state.messageIds);
  state.messageIds.clear();
  try {
    await refetchReactionsForMessages(accountId, chatMid, targets);
  } catch (err) {
    log.warn({ accountId, chatMid, err }, "reaction refetch failed");
  } finally {
    state.fetching = false;
  }
  // detachFetchOps で破棄されたエントリは再予約しない（ログアウト後に
  // タイマーが復活して存在しないクライアントを叩くのを防ぐ）。
  if (reactionRefetchStates.get(key) !== state) return;
  if (state.dirty || state.messageIds.size > 0) {
    // 取得中に届いた op がある: 蓄積された対象 ID で再取得を予約する。
    state.dirty = false;
    scheduleReactionRefetch(accountId, chatMid);
  } else {
    reactionRefetchStates.delete(key);
  }
}

/** 最新ページを取得し、対象メッセージが含まれなければ古いページへ遡る。 */
async function refetchReactionsForMessages(
  accountId: string,
  chatMid: string,
  targets: Set<string>,
): Promise<void> {
  let page = await fetchMessages(accountId, chatMid, REACTION_REFETCH_PAGE_SIZE, {
    force: true,
  });
  let missing = [...targets].filter((id) => !page.some((m) => m.id === id));
  let anchor = page.at(-1);
  let extraPages = 0;
  while (missing.length > 0 && anchor && extraPages < REACTION_REFETCH_MAX_EXTRA_PAGES) {
    const next = await fetchMessages(accountId, chatMid, REACTION_REFETCH_PAGE_SIZE, {
      force: true,
      beforeMessageId: anchor.id,
      beforeDeliveredTime: anchor.createdTime,
    });
    if (next.length === 0) break;
    missing = missing.filter((id) => !next.some((m) => m.id === id));
    anchor = next.at(-1);
    extraPages += 1;
  }
  if (missing.length > 0) {
    log.debug(
      { accountId, chatMid, messageIds: missing },
      "reaction refetch did not reach target messages",
    );
  }
}

/** fetchOps で取得した Operation を全て処理してバッファへ流す */
export async function processFetchedOperations(
  accountId: string,
  ops: Array<{
    type?: string | number;
    param1?: string;
    param2?: string;
    param3?: string;
    message?: unknown;
    revision?: number | bigint;
  }>,
  afterProcessed: (
    events: readonly TalkPollEventPayload[],
  ) => Promise<number[] | undefined> = async () => undefined,
): Promise<void> {
  const stagedEvents: TalkPollEventPayload[] = [];
  let committedSequences: number[] | undefined;
  await processOperationBatch(
    ops,
    async (op) => {
      const opKey = opKeyOf(op);
      // 退避済みの poison op は処理せず捨てる。カーソルが進めば再送されないので、
      // ここに来るのは commit 前の再試行バッチ内だけ。
      if (isOpQuarantined(accountId, opKey)) {
        log.debug(
          { accountId, opType: op.type, revision: op.revision },
          "skipping quarantined poison operation",
        );
        return;
      }
      try {
        await processSingleOperation(accountId, op, (event) => stagedEvents.push(event));
        noteOpSuccess(accountId, opKey);
      } catch (err) {
        const { attempts, quarantined } = await noteOpFailure(accountId, opKey, op, err);
        if (quarantined) {
          // 恒久的に失敗する op を隔離し、バッチ続行とカーソル前進を許可する。
          // 捨てた op は ops-quarantine.jsonl に記録済み。
          log.error(
            { accountId, err, opType: op.type, revision: op.revision, attempts },
            "poison operation quarantined after repeated failures; sync cursor will advance past it",
          );
          return;
        }
        log.warn(
          {
            accountId,
            err,
            opType: op.type,
            revision: op.revision,
            attempts,
            threshold: OPS_POISON_THRESHOLD,
          },
          "operation processing failed; sync cursor will not advance",
        );
        throw err;
      }
    },
    async () => {
      committedSequences = await afterProcessed(stagedEvents);
    },
    async () => {
      for (const [index, event] of stagedEvents.entries()) {
        const seq = committedSequences?.[index];
        if (seq === undefined) pushTalkEvent(accountId, event);
        else pushTalkEventAtSequence(accountId, event, seq);
      }
    },
  );
}

async function processSingleOperation(
  accountId: string,
  op: {
    type?: string | number;
    param1?: string;
    param2?: string;
    param3?: string;
    message?: unknown;
    revision?: number | bigint;
  },
  emitEvent: (event: TalkPollEventPayload) => void,
): Promise<void> {
  const client = requireClient(accountId);
  const myMid = await resolveMyMid(client, accountId);
  const type = String(op.type ?? "");

  // メッセージ系 — op.message があれば直接処理
  if (isReceiveMessageOperationType(type)) {
    if (op.message) {
      const raw = op.message as Record<string, unknown>;
      const chatMid = chatMidFromRaw(raw, myMid);
      let message = mapDecodedRawToMessage(raw, myMid);
      try {
        // e2eeVersion が省略された暗号化Operationも復号関数内の既定値で処理する。
        // chunks があるのにversionだけを理由に飛ばすと E2EE_UNAVAILABLE が永続化される。
        if (Array.isArray(raw.chunks) && raw.chunks.length > 0) {
          const decrypted = await decryptE2EEMessageSafe(client, accountId, chatMid, raw);
          if (decrypted) message = decrypted;
        }
      } catch {
        /* 復号失敗は平文のまま */
      }
      invalidateBoxCursorCache(accountId, chatMid);
      await upsertMessages(accountId, chatMid, [
        { ...message, chatMid, savedAt: new Date().toISOString() },
      ]);
      emitEvent({ kind: "message", chatMid, message });
      logMessageAsync(accountId, chatMid, message);
      dispatchInstalledPluginMessage(accountId, {
        id: message.id,
        chatId: chatMid,
        authorId: message.from,
        text: message.text,
        contentType: message.contentType,
        createdAt: message.createdTime,
      });
      if (String(message.from) !== myMid) {
        const pushDisplay = await resolvePushDisplay(accountId, {
          chatMid,
          senderMid: String(message.from),
          text:
            typeof message.text === "string" && message.text
              ? message.text.slice(0, 80)
              : "新しいメッセージ",
        });
        notifyNewMessage(accountId, pushDisplay);
      }
    }
    return;
  }

  // メッセージ取消
  if (
    type === "DESTROY_MESSAGE" ||
    type === "7" ||
    type === "NOTIFIED_DESTROY_MESSAGE" ||
    type === "8"
  ) {
    const messageId = String(op.param1 ?? "");
    const chatMid = String(op.param2 ?? "");
    if (messageId && /^[ucr]/.test(chatMid)) {
      await markMessageRevoked(accountId, chatMid, messageId);
      emitEvent({ kind: "revoke", chatMid, messageId });
    }
    return;
  }

  // 既読通知
  if (isReadOperationType(type)) {
    const chatMid = String(op.param1 ?? "");
    if (/^[ucr]/.test(chatMid)) {
      emitEvent({ kind: "read", chatMid });
    }
    return;
  }

  // リアクション
  if (
    type === "SEND_REACTION" ||
    type === "139" ||
    type === "NOTIFIED_SEND_REACTION" ||
    type === "140" ||
    type === "NOTIFIED_GCS_REACTION" ||
    type === "154"
  ) {
    const messageId = String(op.param1 ?? "");
    const chatMid = String(op.param2 ?? "");
    if (messageId && /^[ucr]/.test(chatMid)) {
      emitEvent({ kind: "reaction", chatMid, messageId });
      scheduleReactionRefetch(accountId, chatMid, messageId);
    }
    return;
  }

  // 着信通話
  if (type === "NOTIFIED_RECEIVED_CALL" || type === "3") {
    const incoming = normalizeIncomingCall(op);
    if (
      incoming &&
      incoming.callerMid !== myMid &&
      rememberIncomingCall(accountId, incoming, op.revision)
    ) {
      pushTalkEvent(accountId, {
        kind: "call:incoming",
        callMid: incoming.callMid,
        chatMid: incoming.chatMid,
        callerMid: incoming.callerMid,
        callType: incoming.callType,
        receivedAt: incoming.receivedAt,
      });
      log.info(
        {
          accountId,
          callMid: incoming.callMid,
          chatMid: incoming.chatMid,
          callerMid: incoming.callerMid,
        },
        "incoming call",
      );
    }
    return;
  }

  // 通話キャンセル
  if (type === "NOTIFIED_CANCEL_CALL" || type === "NOTIFIED_MISSED_CALL" || type === "4") {
    const callMid = String(op.param1 ?? "");
    const callerMid = String(op.param2 ?? "");
    const pending = finishIncomingCall(
      accountId,
      callMid,
      callerMid.startsWith("u") ? callerMid : undefined,
    );
    const chatMid = pending?.chatMid ?? (callerMid.startsWith("u") ? callerMid : callMid);
    if (/^[ucr]/.test(chatMid)) {
      pushTalkEvent(accountId, { kind: "call:cancel", callMid, chatMid, callerMid });
    }
    return;
  }

  // 通話終了
  if (type === "NOTIFIED_CALL_STATUS" || type === "5") {
    const chatMid = String(op.param1 ?? "");
    if (/^[ucr]/.test(chatMid)) {
      pushTalkEvent(accountId, { kind: "call:end", chatMid });
    }
    return;
  }

  // チャットメンバー変更（招待、参加、退出、キック）
  if (type === "NOTIFIED_INVITE_INTO_CHAT" || type === "33") {
    const chatMid = String(op.param1 ?? "");
    if (/^[ucr]/.test(chatMid)) {
      emitEvent({ kind: "membership", chatMid, event: "invited" });
    }
    return;
  }
  if (
    type === "NOTIFIED_ACCEPT_CHAT_INVITATION" ||
    type === "NOTIFIED_JOIN_CHAT" ||
    type === "35"
  ) {
    const chatMid = String(op.param1 ?? "");
    if (/^[ucr]/.test(chatMid)) {
      emitEvent({ kind: "membership", chatMid, event: "joined" });
    }
    return;
  }
  if (
    type === "NOTIFIED_LEAVE_CHAT" ||
    type === "32" ||
    type === "NOTIFIED_KICKOUT_FROM_CHAT" ||
    type === "34"
  ) {
    const chatMid = String(op.param1 ?? "");
    const targetMid = String(op.param2 ?? "");
    if (/^[ucr]/.test(chatMid)) {
      const event = type === "NOTIFIED_KICKOUT_FROM_CHAT" || type === "34" ? "kicked" : "left";
      emitEvent({ kind: "membership", chatMid, event, targetMid });
    }
    return;
  }

  // チャット情報更新（グループ名変更等）
  if (type === "NOTIFIED_UPDATE_CHAT" || type === "13") {
    const chatMid = String(op.param1 ?? "");
    if (/^[ucr]/.test(chatMid)) {
      emitEvent({ kind: "chat:update", chatMid });
    }
    return;
  }

  // アナウンス（CHATEVENT）
  if (type === "CHATEVENT_NOTIFIED_ANNOUNCE" || type === "NOTIFIED_UPDATE_CHAT_ROOM_ANNOUNCEMENT") {
    const chatMid = String(op.param1 ?? "");
    const text = String(op.param3 ?? op.param2 ?? "");
    if (/^[ucr]/.test(chatMid)) {
      emitEvent({ kind: "announce", chatMid, text });
    }
    return;
  }
}

export function detachFetchOps(accountId: string): void {
  clearTalkEvents(accountId);
  // デバウンス待機中のリアクション再取得も止める。止めないとタイマー発火時に
  // 存在しないクライアントの fetchMessages を叩いて警告ログを出し続ける
  // （取得中のものは runReactionRefetch の finally で再予約されない）。
  const prefix = `${accountId}:`;
  for (const [key, state] of reactionRefetchStates) {
    if (!key.startsWith(prefix)) continue;
    if (state.timer) clearTimeout(state.timer);
    reactionRefetchStates.delete(key);
  }
}

export async function pollTalkEvents(
  accountId: string,
  cursor: number,
): Promise<{ cursor: number; events: TalkPollEvent[]; reset: boolean; seq: number }> {
  requireClient(accountId);
  const durable = await getTalkEventOutbox<TalkPollEventPayload>(accountId);
  restoreTalkEventBuffer(
    accountId,
    durable.events.map(({ seq, event }) => ({ ...event, seq }) as TalkPollEvent),
    durable.seq,
  );
  const batch = drainTalkEvents(accountId, cursor);
  const messageIdsByChat = new Map<string, Set<string>>();
  for (const event of batch.events) {
    if (event.kind !== "message" && event.kind !== "revoke" && event.kind !== "reaction") {
      continue;
    }
    const messageId = event.kind === "message" ? event.message.id : event.messageId;
    const ids = messageIdsByChat.get(event.chatMid) ?? new Set<string>();
    ids.add(messageId);
    messageIdsByChat.set(event.chatMid, ids);
  }
  const visibleIdsByChat = new Map<string, Set<string>>();
  await Promise.all(
    [...messageIdsByChat].map(async ([chatMid, ids]) => {
      const visible = await filterLocallyDeletedMessages(
        accountId,
        chatMid,
        [...ids].map((id) => ({ id })),
      );
      visibleIdsByChat.set(chatMid, new Set(visible.map((message) => message.id)));
    }),
  );
  const events = batch.events.filter((event) => {
    if (event.kind !== "message" && event.kind !== "revoke" && event.kind !== "reaction")
      return true;
    const messageId = event.kind === "message" ? event.message.id : event.messageId;
    return visibleIdsByChat.get(event.chatMid)?.has(messageId) ?? false;
  });
  return { ...batch, events };
}

/** 初回インデックス: 上位チャットの履歴を chatdb に先読み */
export async function runAccountIndex(
  accountId: string,
  opts?: { topChats?: number; messagesPerChat?: number },
): Promise<{ chats: number; messages: number }> {
  const top = opts?.topChats ?? 20;
  const per = opts?.messagesPerChat ?? 40;
  const chats = await fetchChats(accountId, { light: true, refresh: true });
  let msgCount = 0;
  const targets = chats.slice(0, top);
  for (const c of targets) {
    try {
      const msgs = await fetchMessages(accountId, c.mid, per, { force: true, lite: true });
      msgCount += msgs.length;
    } catch (err) {
      log.debug({ accountId, chatMid: c.mid, err }, "index chat failed");
    }
  }
  // プロフィールも温める
  const mids = targets
    .map((c) => c.mid)
    .filter((m) => m.startsWith("u"))
    .slice(0, 80);
  if (mids.length) await fetchContactsBatch(accountId, mids);
  log.info({ accountId, chats: targets.length, messages: msgCount }, "account index done");
  return { chats: targets.length, messages: msgCount };
}
