/**
 * Talk Push で受け取ったイベントをフロント poll 用にバッファする。
 */

import type { Message } from "@vyline/types";

export type TalkPollEventPayload =
  | { kind: "message"; chatMid: string; message: Message }
  | { kind: "revoke"; chatMid: string; messageId: string }
  | { kind: "read"; chatMid: string }
  | { kind: "reaction"; chatMid: string; messageId: string }
  | {
      kind: "call:incoming";
      chatMid: string;
      callerMid: string;
      callType: "audio" | "video";
      callMid?: string;
      receivedAt?: number;
    }
  | { kind: "call:end"; chatMid: string; durationSec?: number; callMid?: string }
  | { kind: "call:cancel"; chatMid: string; callerMid: string; callMid?: string }
  | {
      kind: "membership";
      chatMid: string;
      event: "invited" | "joined" | "left" | "kicked";
      targetMid?: string;
    }
  | { kind: "chat:update"; chatMid: string }
  | { kind: "announce"; chatMid: string; text: string }
  /**
   * E2EE 自己鍵のサーバ照合イベント (#541 の protocol イベントを backend が中継)。
   * 自分の keychain 鍵が対象のため peer の mid は無い。アカウント単位の通知。
   * - keyMismatch: 保存した秘密鍵がサーバ登録公開鍵と不一致（鍵は保存されない）
   * - keyUnverified: 照合不能のため未検証で保存（ログイン後の事後検証に委譲）
   */
  | { kind: "e2ee:keyMismatch"; keyId: number | string; reason?: string }
  | { kind: "e2ee:keyUnverified"; keyId: number | string; reason?: string };

export type TalkPollEvent = TalkPollEventPayload & { seq: number };

type AccountBuffer = {
  seq: number;
  events: TalkPollEvent[];
};

const buffers = new Map<string, AccountBuffer>();
const MAX_EVENTS = 400;

/** 新着イベントを即時に知りたい購読者（SSE push 用）。seq のみを渡し、payload は poll 側で取得する。 */
const seqListeners = new Map<string, Set<(seq: number) => void>>();

export function subscribeTalkEventSeqs(
  accountId: string,
  listener: (seq: number) => void,
): () => void {
  const set = seqListeners.get(accountId) ?? new Set();
  set.add(listener);
  seqListeners.set(accountId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) seqListeners.delete(accountId);
  };
}

export function talkEventBufferSeq(accountId: string): number {
  return buffers.get(accountId)?.seq ?? 0;
}

function notifyTalkEventSeq(accountId: string, seq: number): void {
  const set = seqListeners.get(accountId);
  if (!set) return;
  for (const listener of set) {
    try {
      listener(seq);
    } catch {
      /* 1つの購読者の失敗で他を止めない */
    }
  }
}

export function pushTalkEvent(accountId: string, payload: TalkPollEventPayload): number {
  const buf = buffers.get(accountId) ?? { seq: 0, events: [] };
  buf.seq += 1;
  buf.events.push({ ...payload, seq: buf.seq } as TalkPollEvent);
  if (buf.events.length > MAX_EVENTS) {
    buf.events.splice(0, buf.events.length - MAX_EVENTS);
  }
  buffers.set(accountId, buf);
  notifyTalkEventSeq(accountId, buf.seq);
  return buf.seq;
}

export function pushTalkEventAtSequence(
  accountId: string,
  payload: TalkPollEventPayload,
  seq: number,
): void {
  const buf = buffers.get(accountId) ?? { seq: 0, events: [] };
  if (buf.events.some((event) => event.seq === seq)) return;
  buf.events.push({ ...payload, seq } as TalkPollEvent);
  buf.events.sort((a, b) => a.seq - b.seq);
  if (buf.events.length > MAX_EVENTS) buf.events.splice(0, buf.events.length - MAX_EVENTS);
  buf.seq = Math.max(buf.seq, seq);
  buffers.set(accountId, buf);
  notifyTalkEventSeq(accountId, buf.seq);
}

export function restoreTalkEventBuffer(
  accountId: string,
  events: TalkPollEvent[],
  seq: number,
): void {
  const current = buffers.get(accountId);
  if (current && current.seq >= seq) return;
  const merged = new Map<number, TalkPollEvent>();
  for (const event of current?.events ?? []) merged.set(event.seq, event);
  for (const event of events) merged.set(event.seq, event);
  const ordered = [...merged.values()].sort((a, b) => a.seq - b.seq);
  if (ordered.length > MAX_EVENTS) ordered.splice(0, ordered.length - MAX_EVENTS);
  buffers.set(accountId, { seq: Math.max(current?.seq ?? 0, seq), events: ordered });
}

export function drainTalkEvents(
  accountId: string,
  afterSeq: number,
): { cursor: number; events: TalkPollEvent[]; reset: boolean; seq: number } {
  const buf = buffers.get(accountId);
  const seq = buf?.seq ?? 0;
  // 再起動で seq が巻き戻る / MAX_EVENTS を超えて追い出された場合は再同期が必要
  const reset = afterSeq > 0 && (!buf || buf.seq < afterSeq || afterSeq < buf.seq - MAX_EVENTS);
  if (!buf || reset) {
    return { cursor: reset ? seq : afterSeq, events: [], reset, seq };
  }
  const events = buf.events.filter((e) => e.seq > afterSeq);
  const cursor = events.length > 0 ? events[events.length - 1]!.seq : afterSeq;
  return { cursor, events, reset: false, seq };
}

export function clearTalkEvents(accountId: string): void {
  buffers.delete(accountId);
}
