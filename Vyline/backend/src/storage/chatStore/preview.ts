/**
 * storage/chatStore/preview.ts — ローカルメッセージキャッシュ: メッセージプレビュー・比較ヘルパー。
 *
 * storage/chatStore.ts から挙動を変えずに切り出したもの。
 */

import { normalizeContentType } from "@vyline/types";
import type { StoredChat, StoredMessage } from "../chatStoreTypes.js";
import {
  getDeletedMessageIds,
  isStoredMessageDeleted,
  readLatestStoredMessage,
} from "../chatStoreRelational.js";
import type { ChatDb, MessageCursor } from "./types.js";
import { dirty, memory } from "./state.js";

function compareMessageIdsAscending(left: string, right: string): number {
  if (left === right) return 0;
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
  if (!leftNumeric) return left.localeCompare(right);
  const byLength = left.length - right.length;
  return byLength || left.localeCompare(right);
}

/** 全経路で共通に使う複合順序: 新しい時刻、同時刻なら大きいメッセージIDが先。 */
export function compareMessagesNewestFirst(left: MessageCursor, right: MessageCursor): number {
  const byTime = right.createdTime - left.createdTime;
  return byTime || -compareMessageIdsAscending(left.id, right.id);
}

export function compareMessagesOldestFirst(left: MessageCursor, right: MessageCursor): number {
  const byTime = left.createdTime - right.createdTime;
  return byTime || compareMessageIdsAscending(left.id, right.id);
}

/**
 * 通話の記録の一覧用の表示。本文には「Call History : 0 millisecs, Result: 77」のような
 * 記録用の文字が入るので使わない。種類の見分け方は画面の通話の記録（parseCallMeta）と揃える。
 */
export function callPreviewLabel(meta: Record<string, unknown> | null | undefined): string {
  const typeHint = String(meta?.CALL_TYPE ?? meta?.TYPE ?? "").toUpperCase();
  const video = typeHint.includes("VIDEO") || typeHint === "1" || typeHint === "V";
  const group = meta?.GC_DURATION != null;
  const kind = group
    ? video
      ? "グループビデオ通話"
      : "グループ通話"
    : video
      ? "ビデオ通話"
      : "音声通話";
  const result = String(meta?.RESULT ?? meta?.eventType ?? "").toLowerCase();
  if (result.includes("cancel") || result.includes("miss") || result === "3") {
    return `不在着信 · ${kind}`;
  }
  return kind;
}

export function previewForMessage(message: StoredMessage): string {
  const ct = normalizeContentType(message.contentType);
  if (ct === "CALL") {
    return callPreviewLabel(message.contentMetadata as Record<string, unknown> | undefined);
  }
  const text = message.text?.trim();
  if (text) return text.slice(0, 120);
  // RICH / FLEX は本文が空で、表示用の代替テキストを contentMetadata.ALT_TEXT に持つ
  const alt = message.contentMetadata?.ALT_TEXT?.trim();
  if (alt) return alt.slice(0, 120);
  switch (ct) {
    case "IMAGE":
      return "写真";
    case "VIDEO":
      return "動画";
    case "AUDIO":
      return "音声";
    case "FILE":
      return "ファイル";
    case "STICKER":
      return "スタンプ";
    case "RICH":
      return "リッチメッセージ";
    case "FLEX":
      return "Flexメッセージ";
    case "LOCATION":
      return "位置情報";
    case "CONTACT":
      return "連絡先";
    case "POSTNOTIFICATION":
      return "通知";
    case "UNSENT":
      return "取り消し";
    case "E2EE_UNAVAILABLE":
      // 「メッセージを表示できません」にしない：未解決扱いのままにして、復号済みプレビューを守る
      return "暗号化メッセージ";
    default:
      // NONE / CHATEVENT 等は isUnresolvedLastMessagePreview で未解決扱いにするため、そのまま返す
      return ct || "メッセージ";
  }
}

const ENCRYPTED_LAST_MESSAGE_PREVIEW = "暗号化メッセージ";

export function isUnresolvedLastMessagePreview(value: string | null | undefined): boolean {
  const normalized = value?.trim().toUpperCase();
  return (
    !normalized ||
    normalized === ENCRYPTED_LAST_MESSAGE_PREVIEW.toUpperCase() ||
    normalized === "E2EE_UNAVAILABLE" ||
    normalized === "UNSENT" ||
    normalized === "UNSEND" ||
    normalized === "CHATEVENT" ||
    normalized === "NONE" ||
    normalized === "0"
  );
}

export function shouldPreserveResolvedLastMessagePreview(
  existing: Pick<StoredChat, "lastMessageId" | "lastMessageTime" | "lastMessagePreview">,
  incoming: Pick<StoredChat, "lastMessageId" | "lastMessageTime" | "lastMessagePreview">,
): boolean {
  const sameMessage =
    existing.lastMessageId && incoming.lastMessageId
      ? existing.lastMessageId === incoming.lastMessageId
      : (existing.lastMessageTime ?? 0) > 0 &&
        existing.lastMessageTime === incoming.lastMessageTime;
  return Boolean(
    sameMessage &&
      existing.lastMessagePreview &&
      !isUnresolvedLastMessagePreview(existing.lastMessagePreview) &&
      isUnresolvedLastMessagePreview(incoming.lastMessagePreview),
  );
}

/** 以前の previewForMessage が保存した内部の種類名・旧表示文言（RICH など） */
const LEGACY_TYPE_PREVIEWS = new Set([
  "RICH",
  "FLEX",
  "POSTNOTIFICATION",
  "LOCATION",
  "CONTACT",
  "CALL",
  "画像",
  "投稿のお知らせ",
]);

/** 保存済みのプレビューが内部の種類名なら、最新の保存メッセージから作り直す（読み出し時のみ） */
export function withReadableTypePreview(accountId: string, chat: StoredChat): StoredChat {
  const rawCall = isRawCallHistoryPreview(chat.lastMessagePreview);
  if (!rawCall && (!chat.lastMessageId || !LEGACY_TYPE_PREVIEWS.has(chat.lastMessagePreview ?? "")))
    return chat;
  const db = memory.get(accountId);
  const latest = !chat.lastMessageId
    ? undefined
    : dirty.has(accountId) && db
      ? db.messages[chat.mid]?.[chat.lastMessageId]
      : readLatestStoredMessage(accountId, chat.mid);
  if (!latest || latest.id !== chat.lastMessageId) {
    // 元のメッセージが手元に無くても、通話の記録の生の文字は出さない
    return rawCall ? { ...chat, lastMessagePreview: "通話" } : chat;
  }
  return { ...chat, lastMessagePreview: previewForMessage(latest) };
}

/** 以前のプレビューに保存された通話の記録の生の文字（「Call History : 0 millisecs, Result: 77」） */
export function isRawCallHistoryPreview(value: string | null | undefined): boolean {
  return /^Call History\s*:/i.test(value?.trim() ?? "");
}

/**
 * 一覧の最終メッセージが取れていない（プレビューが空・未解決）トークは、保存済みの履歴の
 * 最新メッセージから埋める。LINE の box に lastMessages が無いと、要約が古い ID のまま空になり、
 * トークを開いたとき（履歴から表示）と一覧で表示が食い違うため。読み出し時のみで書き戻さない。
 */
/** dirty 時のメモリキャッシュから最新の非削除メッセージを取る。tombstone は1クエリでまとめて取得する（1件ずつの isStoredMessageDeleted 呼び出しは、キャッシュ件数分のクエリになる）。 */
function latestNonDeletedCachedMessage(
  db: ChatDb,
  accountId: string,
  chatMid: string,
): StoredMessage | undefined {
  const cached = db.messages[chatMid] ?? {};
  const tombstoned = getDeletedMessageIds(accountId, chatMid, Object.keys(cached));
  return Object.values(cached)
    .filter((message) => !tombstoned.has(message.id))
    .sort(compareMessagesNewestFirst)[0];
}

export function withLatestStoredPreview(accountId: string, chat: StoredChat): StoredChat {
  if (!isUnresolvedLastMessagePreview(chat.lastMessagePreview)) return chat;
  const db = memory.get(accountId);
  const latest =
    dirty.has(accountId) && db
      ? latestNonDeletedCachedMessage(db, accountId, chat.mid)
      : readLatestStoredMessage(accountId, chat.mid);
  if (!latest) return chat;
  return fillPreviewFromStoredMessage(chat, latest);
}

/**
 * 空・未解決のプレビューを、保存済みの最新メッセージで埋める。
 * 履歴の方が古いとき（要約が指す最終メッセージが履歴に無い。LINE の通知メッセージのように
 * 履歴の取得に出てこず、中身も空のものがある）は、文だけを埋め、日時と ID は要約のままにする。
 * 空のままだと、開いたとき（履歴から表示）と一覧で表示が食い違う。
 */
export function fillPreviewFromStoredMessage(chat: StoredChat, latest: StoredMessage): StoredChat {
  // Preserve meaningful unresolved states such as encrypted, unsent, or call-event previews.
  const currentPreview = chat.lastMessagePreview?.trim();
  if (currentPreview && !["NONE", "0"].includes(currentPreview.toUpperCase())) return chat;
  const preview = previewForMessage(latest);
  if (isUnresolvedLastMessagePreview(preview)) return chat;
  const summaryCursor = chat.lastMessageId
    ? { id: chat.lastMessageId, createdTime: chat.lastMessageTime ?? 0 }
    : undefined;
  if (
    latest.createdTime < (chat.lastMessageTime ?? 0) ||
    (summaryCursor && compareMessagesNewestFirst(latest, summaryCursor) > 0)
  ) {
    return { ...chat, lastMessagePreview: preview };
  }
  return {
    ...chat,
    lastMessageId: latest.id,
    lastMessageTime: latest.createdTime,
    lastMessagePreview: preview,
  };
}

export function withoutDeletedPreview(accountId: string, chat: StoredChat): StoredChat {
  if (!chat.lastMessageId || !isStoredMessageDeleted(accountId, chat.mid, chat.lastMessageId))
    return chat;
  const db = memory.get(accountId);
  const latest =
    dirty.has(accountId) && db
      ? latestNonDeletedCachedMessage(db, accountId, chat.mid)
      : readLatestStoredMessage(accountId, chat.mid);
  const updated = { ...chat, hasMessages: Boolean(latest) };
  updated.lastMessageId = undefined;
  updated.lastMessageTime = undefined;
  updated.lastMessagePreview = undefined;
  if (latest) {
    updated.lastMessageId = latest.id;
    updated.lastMessageTime = latest.createdTime;
    updated.lastMessagePreview = previewForMessage(latest);
  }
  return updated;
}
