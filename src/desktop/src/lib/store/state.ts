/**
 * useStore の State 型とスライシング用の set/get 型。
 */

import type { Announcement } from "../../api/client.js";
import type { MentionDraft } from "../../utils/mention.js";
import type { ContactInfo } from "../mappers.js";
import type { Chat, Message, Screen, SelfProfile, Settings, VyTheme } from "../store-types.js";
import type { StickerFavorite } from "../../utils/stickerFavorites.js";
import type { Chat as LineChat, Message as LineMessage, Preferences } from "@vyline/types";

export type State = {
  screen: Screen;
  /** PRデモ用。true の間は実アカウント・外部APIを使用しない。 */
  demoMode: boolean;
  accountId: string | null;
  activeChatId: string | null;
  theme: VyTheme;
  settings: Settings;
  chats: Chat[];
  messages: Message[];
  announcements: Record<string, Announcement[]>;
  drafts: Record<string, string>;
  draftSticons: Record<string, import("../../utils/lineSticon.js").SticonResource[]>;
  draftMentions: Record<string, MentionDraft[]>;
  replyToId: string | null;
  highlightMessageId: string | null;
  /** チャットを開くときの初期位置。未読の先頭、なければ末尾。 */
  initialChatScrollMessageId: string | null;
  /** 未読件数はチャットを開くと即時0になるため、初期位置確定まで保持する。 */
  initialChatScrollUnreadCount: number;
  /** 初回履歴が届くまで初期スクロールを確定しない。 */
  initialChatScrollPending: boolean;
  initialChatScrollMode: "unread" | "bottom" | null;
  showUpdateNote: boolean;
  showManualWhatsNew: boolean;
  seenUpdateVersion: string;
  profileDrawerOpen: boolean;
  self: SelfProfile;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  customOrder: string[];
  memberProfile: { chatId: string; memberId: string } | null;
  /**
   * 相手公開鍵の変更で送信が止まったときの確認ダイアログ (H2 TOFU ピンニング)。
   * messageId は止まった楽観メッセージ (retry 情報付き)。確認後に再送信する。
   */
  peerKeyChangePrompt: {
    accountId: string;
    chatMid: string;
    messageId: string;
    mid: string;
    oldKeyId: number;
    newKeyId: number;
    oldFingerprint: string;
    newFingerprint: string;
  } | null;
  setPeerKeyChangePrompt: (
    v: {
      accountId: string;
      chatMid: string;
      messageId: string;
      mid: string;
      oldKeyId: number;
      newKeyId: number;
      oldFingerprint: string;
      newFingerprint: string;
    } | null,
  ) => void;
  /**
   * 受信側で検出した相手公開鍵の変更 (未確認) のバナー表示用。
   * トークを開いたときに取得し、確認済みになるまで表示し続ける。
   */
  peerKeyChangeNotice: {
    accountId: string;
    chatMid: string;
    mid: string;
    oldKeyId: number;
    newKeyId: number;
    oldFingerprint: string;
    newFingerprint: string;
    detectedAt: number;
  } | null;
  setPeerKeyChangeNotice: (
    v: {
      accountId: string;
      chatMid: string;
      mid: string;
      oldKeyId: number;
      newKeyId: number;
      oldFingerprint: string;
      newFingerprint: string;
      detectedAt: number;
    } | null,
  ) => void;
  /**
   * #541 の E2EE 自己鍵イベント（自分の keychain 鍵がサーバと不一致）。
   * ペイロードに相手 mid は無いためアカウント単位の通知。送信鍵には選ばれない。
   */
  e2eeSelfKeyMismatch: {
    accountId: string;
    keyId: number | string;
    reason: string;
    detectedAt: number;
  } | null;
  /** mismatch ダイアログの開閉。バナーは mismatch がある限り残る。 */
  e2eeSelfKeyDialogOpen: boolean;
  /**
   * #541 の照合不能イベント（未検証で保存）。送信は止めない。控えめな表示のみ。
   */
  e2eeSelfKeyUnverified: {
    accountId: string;
    keyId: number | string;
    reason: string;
    detectedAt: number;
  } | null;
  setE2EESelfKeyMismatch: (
    v: {
      accountId: string;
      keyId: number | string;
      reason: string;
      detectedAt: number;
    } | null,
  ) => void;
  setE2EESelfKeyDialogOpen: (open: boolean) => void;
  setE2EESelfKeyUnverified: (
    v: {
      accountId: string;
      keyId: number | string;
      reason: string;
      detectedAt: number;
    } | null,
  ) => void;
  /** GET /line/:accountId/e2ee/self-key で現在状態を取得して反映する。 */
  syncE2EESelfKeyStatus: () => Promise<void>;
  /** POST recheck で送信鍵を選び直し、結果を返す（新規登録しない）。 */
  recheckE2EESelfKey: () => Promise<{
    ok: boolean;
    reason?: string;
    senderKeyId?: number | null;
  }>;
  loadingChats: boolean;
  loadingMessages: boolean;
  indexing: { active: boolean; label: string } | null;
  /** 個別チャットの「既読を無効化」設定（mid → 無効化） */
  readDisabledMids: Record<string, boolean>;
  stickerFavorites: StickerFavorite[];
  /** サーバーの設定を読めたか。読めるまでは、既読を自動で送らない。 */
  preferencesReady: boolean;
  /** ブロック中のユーザー MID 一覧（送信抑止・UI 表示に使用） */
  blockedMids: string[];
  /** 誤操作防止のため操作を禁止するチャット MID 一覧 */
  lockedChatMids: string[];

  /** chatId → 既読ウォーターマーク（DB永続化） */
  readWatermarks: Record<
    string,
    {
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
      at: number;
    }
  >;

  setScreen: (s: Screen) => void;
  setAccountId: (id: string | null) => void;
  /** このアカウントの、ブラウザに残した設定を開く */
  openPreferences: (accountId: string | null) => void;
  /** サーバーの設定を読み、残っている変更を送る。失敗しても、後で繰り返す。 */
  connectPreferences: (accountId: string, mid: string) => Promise<void>;
  /** ほかの端末や引き継ぎで変わった設定を読み直す */
  refreshPreferences: () => Promise<void>;
  /** 変えた項目をサーバーに保存する */
  savePreferences: (changes: Preferences) => void;
  saveChatImage: (image: string) => void;
  toggleChatReadDisabled: (id: string) => void;
  /** ブロック中一覧をサーバから再取得して反映（アカウント切替時・UI からの呼び出し） */
  syncBlockedMids: () => Promise<void>;
  /** ローカルにブロック状態を反映（block/unblock 直後に呼ぶ） */
  setBlockedMids: (mids: string[]) => void;
  /** ブロック中なら true（送信抑止用） */
  isBlockedMid: (mid: string) => boolean;
  syncChatLocks: () => Promise<void>;
  setChatLocked: (chatMid: string, locked: boolean) => Promise<boolean>;
  openChat: (id: string) => void;
  _activateChat: (id: string, opts?: { history?: boolean }) => void;
  closeChat: () => void;
  dismissUpdateNote: () => void;
  openManualWhatsNew: () => void;
  closeManualWhatsNew: (openChat?: boolean) => void;
  setProfileDrawer: (open: boolean) => void;
  setIndexing: (v: { active: boolean; label: string } | null) => void;
  /** 一時的な上部ステータス通知（自動消去） */
  showNotice: (msg: string, ms?: number) => void;
  notice: string | null;

  hydrateLineData: (payload: {
    profile: {
      mid?: string;
      displayName: string;
      statusMessage: string;
      thumbnailUrl?: string;
      phoneticName?: string;
      pictureStatus?: string;
      musicProfile?: string;
      birthday?: { display?: string } | null;
      backgroundUrl?: string;
      profileId?: string;
      premium?: {
        active: boolean;
        planType?: string | number;
        validUntil?: number;
        onFreeTrial?: boolean;
        willExpire?: boolean;
      } | null;
    } | null;
    chats: LineChat[];
    messages: LineMessage[];
    readyChatId: string | null;
    contactCache: Map<string, ContactInfo>;
  }) => void;

  resetAccountData: () => void;

  sendMessage: (
    chatId: string,
    text: string,
    opts?: {
      contentMetadata?: Record<string, string>;
      mute?: boolean;
      /** 入力欄を使わない送信。書きかけの文と返信先を残し、返信にもしない。 */
      keepDraft?: boolean;
    },
  ) => Promise<void>;
  sendSticker: (
    chatId: string,
    packageId: string,
    stickerId: string,
    isPremium?: boolean,
  ) => Promise<void>;
  sendCombinationSticker: (
    chatId: string,
    items: Array<{ packageId: string; stickerId: string; x?: number; y?: number; size?: number }>,
  ) => Promise<void>;
  sendLineEmoji: (chatId: string, packageId: string, sticonId: string) => Promise<void>;
  sendImageFile: (chatId: string, file: File) => Promise<void>;
  sendAudio: (chatId: string, seconds: number, blob: Blob) => Promise<void>;
  revokeMessage: (id: string) => Promise<void>;
  editMessage: (id: string, newText: string) => Promise<void>;
  toggleShowOriginal: (id: string) => void;
  retryMessage: (id: string) => Promise<void>;
  markRead: (id: string) => Promise<void>;
  markChatRead: (id: string, target?: string | { force?: boolean }) => Promise<boolean>;
  markAllChatsRead: () => Promise<void>;
  setDraft: (chatId: string, text: string) => void;
  setDraftSticons: (
    chatId: string,
    sticons: import("../../utils/lineSticon.js").SticonResource[],
  ) => void;
  setDraftMentions: (chatId: string, mentions: MentionDraft[]) => void;
  setReplyTo: (messageId: string | null) => void;
  scrollToMessage: (messageId: string) => void;
  openDirectChatWith: (memberMid: string) => void;

  togglePin: (id: string) => void;
  toggleHide: (id: string) => void;
  setHidden: (id: string, hidden: boolean) => void;
  toggleMute: (id: string) => void;
  setCustomOrder: (ids: string[]) => void;
  reorderChat: (dragId: string, targetId: string) => void;
  moveChat: (id: string, dir: -1 | 1) => void;

  setSidebarWidth: (w: number) => void;
  toggleSidebar: () => void;
  setSidebarCollapsed: (v: boolean) => void;

  openMemberProfile: (chatId: string, memberId: string) => void;
  closeMemberProfile: () => void;

  setTheme: (t: VyTheme) => void;
  updateThemeField: (field: keyof VyTheme, value: string | number) => void;
  updateSetting: <K extends keyof Settings>(k: K, v: Settings[K]) => void;
  /** テーマ・設定・表示状態を初期値へ戻す（ログイン状態・チャット・メッセージは保持） */
  resetSettings: () => void;
  setLocalName: (chatId: string, name: string) => void;
  toggleStickerFavorite: (favorite: StickerFavorite) => void;
  updateSelf: (patch: Partial<SelfProfile>) => void;

  refreshChats: () => Promise<void>;
  refreshChatsSilently: () => Promise<void>;
  refreshMessages: (chatId: string, opts?: { force?: boolean }) => Promise<void>;
  refreshReadReceipts: (chatId: string, opts?: { force?: boolean }) => Promise<void>;
  mergeIncomingMessages: (
    chatId: string,
    incoming: LineMessage[],
    opts?: { silent?: boolean },
  ) => void;
  applyRevoked: (chatId: string, messageId: string) => void;
  /** 取消し済みメッセージを履歴から復元 */
  restoreRevokedMessage: (chatId: string, messageId: string) => Promise<void>;
  /** 楽観リアクション更新（UNDO は自分の全リアクション除去） */
  setMessageReaction: (messageId: string, reaction: "UNDO" | string, myMid: string) => void;
  fetchMessageHistory: (chatId: string, messageId: string) => Promise<Message["history"]>;
  backfillChat: (chatId: string) => Promise<void>;
  pollMessagesDelta: (chatId: string) => Promise<void>;
  pollIncoming: () => Promise<void>;
  loadAnnouncements: (chatId: string) => Promise<void>;
  addAnnouncement: (chatId: string, a: Announcement) => void;
  removeAnnouncement: (chatId: string, seq: string) => void;
};

export type StoreSet = import("../createStore.js").StoreSet<State>;
export type StoreGet = import("../createStore.js").StoreGet<State>;
