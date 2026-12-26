/**
 * src/types/index.ts
 *
 * フロントエンド・バックエンド共有の型定義。
 * ここを single source of truth にする。
 */

// ─── Account ──────────────────────────────────

export interface LineBirthday {
  /** "YYYY" or empty when year hidden */
  year?: string;
  /** "MMDD" (LINE 形式) or "MM-DD" */
  day?: string;
  /** 表示用 "M月D日" / "YYYY年M月D日" */
  display?: string;
  yearEnabled?: boolean;
  dayEnabled?: boolean;
}

export interface LineProfile {
  mid: string;
  userid: string;
  displayName: string;
  phoneticName: string;
  pictureStatus: string;
  thumbnailUrl: string;
  statusMessage: string;
  picturePath: string;
  musicProfile: string;
  videoProfile: string;
  profileId: string;
  /** プロフィール背景（カバー）URL */
  backgroundUrl?: string | undefined;
  birthday?: LineBirthday | null | undefined;
  /** アカウント種別: USER=1 / BOT=2（公式アカウントは BOT） */
  userType?: number;
  /** LYP Premium の加入状態 */
  premium?: {
    active: boolean;
    planType?: string | number;
    validUntil?: number;
    onFreeTrial?: boolean;
    willExpire?: boolean;
  };
}

/** VylineCache から返す軽量プロフィール */
export interface VylineCachedProfile {
  mid: string;
  displayName: string;
  thumbnailUrl?: string;
  statusMessage?: string;
  musicProfile?: string;
  birthday?: string;
  backgroundUrl?: string;
  updatedAt: number;
}

export interface VylineCachedGroup {
  chatMid: string;
  name: string;
  thumbnailUrl?: string;
  memberMids: string[];
  members: Array<{ mid: string; displayName: string; thumbnailUrl?: string }>;
  updatedAt: number;
}

export * from "./accountFeatures.js";
export * from "./contentTypes.js";
export * from "./unsendPolicy.js";
export * from "./callVideo.js";
export * from "./callRecording.js";
export * from "./readIntervalsV4.js";

// ─── Chat ─────────────────────────────────────

export type ChatKind = "group" | "room" | "direct" | "unknown";

export interface Chat {
  mid: string;
  name: string;
  hasMessages: boolean;
  kind: ChatKind;
  lastMessageTime: number;
  /** 最終メッセージ ID（getMessageBoxes の lastDeliveredMessageId） */
  lastMessageId?: string;
  /** 最後に受信したメッセージ ID（未読イベントの再配信判定用） */
  lastIncomingMessageId?: string;
  /** プロフィール/グループアイコン URL（無ければ空） */
  thumbnailUrl?: string;
  /** 一覧用の最終メッセージ短いプレビュー */
  lastMessagePreview?: string;
  /** 未読数（取得できない場合は undefined） */
  unreadCount?: number;
  /** 退出・キック済み（joined に無いが messageBox に残る） */
  left?: boolean;
  /** 公式アカウント（userType=BOT） */
  isOfficial?: boolean;
  /** 外部バックアップから復元された履歴を持つ */
  restoredHistory?: boolean;
  /** ステータスメッセージ（直接トーク相手） */
  statusMessage?: string;
  /** プロフィール背景 URL */
  backgroundUrl?: string;
  /** 自分自身（Keepメモ）トーク */
  isSelf?: boolean;
  /** TalkService.getChats の現在値 */
  notificationDisabled?: boolean;
  /** true の場合は招待チケット経由の参加を禁止 */
  preventedJoinByTicket?: boolean;
}

// ─── Message ──────────────────────────────────

export interface MessageContentMeta {
  STKPKGID?: string;
  STKID?: string;
  STKVER?: string;
  STKTXT?: string;
  /** 通話・イベント系の表示用ヒント */
  eventType?: string;
  /** Flex / RICH 共通 */
  ALT_TEXT?: string;
  /** Flex Message JSON（通常は JSON 文字列。オブジェクトで来る場合もある） */
  FLEX_JSON?: string;
  FLEX_VER?: string;
  EFFECT_TAG?: string;
  /** RICH (contentType=17) Image Map */
  MARKUP_JSON?: string;
  DOWNLOAD_URL?: string;
  SPEC_REV?: string;
  PUBLIC?: string;
  /** 通話系メタ（Desktop / サーバ依存） */
  DURATION?: string;
  GC_DURATION?: string;
  CALL_TYPE?: string;
  RESULT?: string;
  TYPE?: string;
  [key: string]: string | undefined;
}

export type RetryIntent =
  | {
      kind: "text";
      text: string;
      relatedMessageId?: string;
      contentMetadata?: Record<string, string>;
    }
  | { kind: "sticker"; packageId: string; stickerId: string; isPremium?: boolean }
  | {
      kind: "combinationSticker";
      items: Array<{ packageId: string; stickerId: string; x?: number; y?: number; size?: number }>;
    }
  | { kind: "emoji"; packageId: string; sticonId: string };

export interface Message {
  id: string;
  from: string;
  to: string;
  text: string | null;
  contentType: string;
  createdTime: number;
  isMyMessage: boolean;
  /** LINE contentMetadata（スタンプ ID 等） */
  contentMetadata?: MessageContentMeta | null;
  /** グループ既読数（取得できる場合） */
  readCount?: number;
  /** グループ: 既読したメンバー mid（分かる範囲） */
  readBy?: string[];
  /** DM: 相手が既読したか（自分の送信分） */
  seen?: boolean;
  /** 返信先メッセージ ID（LINE の「返信」機能。テキストへの引用埋め込みではない） */
  relatedMessageId?: string | null;
  /** 絵文字リアクション（LINE MessageReactionType の数値） */
  reactions?: MessageReaction[];
  /** 動くスタンプ（STKOPT="A"） */
  stickerAnimated?: boolean;
  /** くっつきスタンプ（位置固定マーカーあり） */
  stickerSticky?: boolean;
  /** メッセージ編集済みフラグ */
  isEdited?: boolean;
  /** 編集日時 (ms) */
  updatedTime?: number;
  /** 編集前のオリジナルテキスト（ローカルキャッシュ用） */
  originalText?: string;
  /** メッセージ状態 */
  messageState?: "normal" | "edited" | "revoked-by-other" | "revoked-by-self";
  /** 状態変更履歴 */
  history?: Array<{
    state: "normal" | "edited" | "revoked-by-other" | "revoked-by-self";
    text: string | null;
    contentType: string;
    updatedTime: number;
  }>;
  /** 取り消し前のメッセージ本体スナップショット */
  revokedSnapshot?: MessageSnapshot;
}

export type MessageSnapshot = Omit<Message, "history" | "revokedSnapshot">;

export interface MessageReaction {
  /** リアクションしたユーザー mid */
  fromMid: string;
  /** リアクション時刻 (ms) */
  atMillis: number;
  /** MessageReactionType: NICE=2 LOVE=3 FUN=4 AMAZING=5 SAD=6 OMG=7 */
  type: number;
}

// ─── API Response shapes ──────────────────────

export interface ApiOk {
  ok: true;
}

export interface ApiError {
  ok: false;
  error: string;
  /** Request may have reached the service even though Vyline did not receive a conclusive reply. */
  deliveryStatus?: "unknown" | "rejected" | "restricted";
  code?: string;
  /** E2EE_PEER_KEY_CHANGED (409) のときに付く、鍵変更の新旧情報。 */
  peerKeyChange?: PeerKeyChangeInfo;
  /** 平文フォールバックの確認要求理由（E2EE_PLAIN_CONFIRM_REQUIRED のとき）。 */
  reason?: string;
  /** 平文送信に呼び出し側の明示確認が必要（409）。 */
  plainSendRequiresConfirmation?: boolean;
}

/** 相手公開鍵の変更 (H2 TOFU ピンニング)。フィンガープリントは公開鍵の SHA-256 hex。 */
export interface PeerKeyChangeInfo {
  mid: string;
  oldKeyId: number;
  newKeyId: number;
  oldFingerprint: string;
  newFingerprint: string;
}

export type ApiResult<T> = ({ ok: true } & T) | ApiError;

export type ProfileResponse = ApiResult<{ profile: LineProfile }>;

export type SavedSession = {
  accountId: string;
  savedAt: string;
  hasToken: boolean;
  active?: boolean;
  /** access token の期限切れ等で、同じ accountId の再認証が必要。 */
  reauthRequired?: boolean;
  mid?: string;
  displayName?: string;
  picturePath?: string;
  statusMessage?: string;
  hasRefreshToken?: boolean;
  tokenRefreshAt?: number;
  premium?: {
    active: boolean;
    planType?: string | number;
    validUntil?: number;
    onFreeTrial?: boolean;
    willExpire?: boolean;
  };
};

// ─── Call ─────────────────────────────────────

export type CallType = "AUDIO" | "VIDEO";

export interface CallParticipant {
  mid: string;
  hasAudioStream: boolean;
  hasVideoStream: boolean;
}

export interface CallRoute {
  /** サーバーが割り当てた通話識別子 */
  callId?: string;
  /** メディアサーバーホスト (cscf) */
  cscfHost?: string;
  /** ミックスサーバーホスト */
  mixHost?: string;
  /** フロムトークン */
  fromToken?: string;
  [key: string]: unknown;
}
