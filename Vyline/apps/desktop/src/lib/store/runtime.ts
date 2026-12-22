/**
 * store のモジュール共有ランタイムキャッシュ（既読・ポーリング・デバウンス等）。
 * アカウント単位の永続 state ではなく、セッション内の揮発状態を置く。
 */

import type { Message } from "../store-types.js";

/** 一覧の最後の時刻が履歴の最新よりこれ以上新しければ、履歴に出てこないメッセージがあるとみなす。 */
export const BOX_AHEAD_TOLERANCE_MS = 60_000;
/** chatId → 送信済み lastMessageId（一覧の方が新しいときは box:<時刻>。既読 API の重複抑止） */
export const readReceiptSent = new Map<string, string>();
export const readReceiptResolvedIds = new Map<string, string>();
export const markReadInflight = new Map<
  string,
  { messageId: string; marker?: string; promise: Promise<boolean> }
>();

/** chatId → 進行中の既読ポーリング */
export const readReceiptInflight = new Map<string, Promise<void>>();
export const readReceiptForceInflight = new Map<string, Promise<void>>();
/** このセッションで一度でも既読を取得した chat（再読み込み直後の古い発言も一度は確認する） */
export const readReceiptCheckedChats = new Set<string>();
/** account reset/switch 後に完了した古い既読取得を破棄する世代番号 */
let readReceiptGeneration = 0;

export function getReadReceiptGeneration(): number {
  return readReceiptGeneration;
}
export const messageReactionCache = new Map<string, NonNullable<Message["reactions"]>>();
/** 既読ウォーターマークのキャッシュ有効時間 — 読み込み高速化のため毎回の既読取得を避ける */
export const READ_WATERMARK_TTL_MS = 5_000;
export const MAX_CACHED_READ_CHATS = 96;
/** accountId → Talk poll カーソル */
export const eventPollCursor = new Map<string, number>();
/** accountId → 進行中の poll */
export const pollIncomingInflight = new Map<string, Promise<void>>();
/** chat:update / membership イベント連発時の一覧再取得をまとめる trailing タイマー */
export const chatListRefreshTimer: { current: ReturnType<typeof setTimeout> | null } = {
  current: null,
};
/** showNotice の自動消去タイマー */
export const noticeTimer: { current: ReturnType<typeof setTimeout> | null } = { current: null };
/** chatId → refresh 遅延タイマー（連続送信時の refreshMessages 抑制） */
export const refreshDebounce = new Map<string, ReturnType<typeof setTimeout>>();
/** accountId → delta 実行間隔制御 */
export const lastDeltaPollAt = new Map<string, number>();
/** chatId → 進行中のギャップ backfill（重複抑止） */
export const backfillInflight = new Map<string, Promise<void>>();
/** mid → プロフィール取得済み（重複 API 抑止） */
export const contactFetched = new Set<string>();
/** このセッションでユーザーが明示的に開いた chatId（自動既読ガード） */
export const sessionOpenedChats = new Set<string>();
/**
 * window を実際に見ているか（自動既読・未読ゼロ化のゲート）。
 * 非表示/非フォーカス中に既読を送ると、利用者が読む前に相手側で既読になる。
 * DOM の無いテスト環境では従来どおり見ている扱いにする。
 */
export function windowInView(): boolean {
  return (
    typeof document === "undefined" ||
    (document.visibilityState === "visible" && document.hasFocus())
  );
}
export const deferredPeerMessagesByChat = new Map<
  string,
  {
    baselineUnread: number;
    messages: Map<string, Pick<Message, "id" | "authorId" | "createdAt">>;
  }
>();

/** 最近既読にした chat の時刻（サーバ反映前の未読上書き抑止） */
export const recentlyReadAt = new Map<string, number>();
/**
 * 読み直し直後は accountId が null から始まり、setAccountId で一覧が空になる。
 * そのとき端末内に保存していたピン留め・ローカル名を退避し、一覧の再取得時に戻す。
 */
let restoredChatPrefs = new Map<string, { pinned?: boolean; localName?: string }>();

/** setAccountId で復元済み設定を作り直す。モジュール外から let を再代入できないため setter を供給。 */
export function resetRestoredChatPrefs(
  entries: Iterable<readonly [string, { pinned?: boolean; localName?: string }]>,
): void {
  restoredChatPrefs = new Map(entries);
}

export function getRestoredChatPrefs(): ReadonlyMap<
  string,
  { pinned?: boolean; localName?: string }
> {
  return restoredChatPrefs;
}
export const RECENTLY_READ_WINDOW_MS = 60_000;

export const accountChatKey = (accountId: string, chatId: string) => `${accountId}:${chatId}`;
export const accountDraftKey = (accountId: string | null, chatId: string) =>
  `${accountId ?? "anonymous"}:${chatId}`;

// push が機能しない環境でもアクティブチャットの受信を保証するための間隔
export const DELTA_POLL_MIN_MS = 10_000;

/**
 * アカウント切替/リセット時にランタイムキャッシュを全破棄し、既読世代を進める。
 * setAccountId / resetAccountData の双方から呼ぶ（二重列挙のドリフト防止）。
 */
export function clearAccountRuntimeState(): void {
  readReceiptGeneration += 1;
  contactFetched.clear();
  readReceiptSent.clear();
  readReceiptResolvedIds.clear();
  markReadInflight.clear();
  readReceiptCheckedChats.clear();
  readReceiptInflight.clear();
  readReceiptForceInflight.clear();
  backfillInflight.clear();
  eventPollCursor.clear();
  pollIncomingInflight.clear();
  if (chatListRefreshTimer.current) clearTimeout(chatListRefreshTimer.current);
  chatListRefreshTimer.current = null;
  if (noticeTimer.current) clearTimeout(noticeTimer.current);
  noticeTimer.current = null;
  messageReactionCache.clear();
  recentlyReadAt.clear();
  deferredPeerMessagesByChat.clear();
  for (const timer of refreshDebounce.values()) clearTimeout(timer);
  refreshDebounce.clear();
  lastDeltaPollAt.clear();
  sessionOpenedChats.clear();
}
