import type { Settings } from "../store-types.js";
import type { State } from "./state.js";
import { THEME_PRESETS } from "@vyline-dev/themes";

export function createDefaultSettings(): Settings {
  return {
    uiLanguage: "system",
    animationMode: "vyline",
    readReceipts: true,
    plainSendAutoFallback: false,
    showReaderList: true,
    streamerMode: false,
    streamerMaskNames: true,
    streamerMaskAvatars: true,
    streamerMaskUrls: true,
    compactDensity: false,
    fontScale: 1,
    enterToSend: true,
    chatSort: "recent",
    bubbleTail: true,
    showStatusMessage: true,
    showBackground: true,
    highQualityImages: false,
    mediaAutoSave: true,
    linkPreviewLimit: 3,
    proxyEnabled: false,
    proxyUrl: "",
    notificationsEnabled: true,
    receiveBetaUpdates: false,
    updateNotificationsEnabled: true,
    webNotificationsEnabled: false,
    hideNotificationContent: true,
    betaBlockCheckManual: false,
    betaBlockCheckAuto: false,
    betaMidSearch: false,
    betaAgentI: false,
    betaBlockedListSqliteSync: false,
    aiEnabled: true,
    betaWindowsLineTokens: false,
  };
}

/** persist されていない揮発フィールドも含む初期 state。actions はスライスが供給する。 */
export function createInitialState(): Pick<
  State,
  | "screen"
  | "demoMode"
  | "accountId"
  | "activeChatId"
  | "theme"
  | "settings"
  | "chats"
  | "messages"
  | "drafts"
  | "draftSticons"
  | "draftMentions"
  | "replyToId"
  | "highlightMessageId"
  | "initialChatScrollMessageId"
  | "initialChatScrollUnreadCount"
  | "initialChatScrollPending"
  | "initialChatScrollMode"
  | "showUpdateNote"
  | "showManualWhatsNew"
  | "seenUpdateVersion"
  | "profileDrawerOpen"
  | "self"
  | "sidebarWidth"
  | "sidebarCollapsed"
  | "customOrder"
  | "memberProfile"
  | "peerKeyChangePrompt"
  | "peerKeyChangeNotice"
  | "e2eeSelfKeyMismatch"
  | "e2eeSelfKeyDialogOpen"
  | "e2eeSelfKeyUnverified"
  | "loadingChats"
  | "loadingMessages"
  | "indexing"
  | "readDisabledMids"
  | "stickerFavorites"
  | "preferencesReady"
  | "blockedMids"
  | "lockedChatMids"
  | "notice"
  | "announcements"
  | "readWatermarks"
> {
  return {
    screen: "hub",

    demoMode: false,

    accountId: null,

    activeChatId: null,

    theme: THEME_PRESETS[0]!,

    settings: createDefaultSettings(),

    chats: [],

    messages: [],

    drafts: {},

    draftSticons: {},

    draftMentions: {},

    replyToId: null,

    highlightMessageId: null,

    initialChatScrollMessageId: null,

    initialChatScrollUnreadCount: 0,

    initialChatScrollPending: false,

    initialChatScrollMode: null,

    showUpdateNote: true,

    showManualWhatsNew: false,

    seenUpdateVersion: "",

    profileDrawerOpen: false,

    self: { name: "Vyline", avatar: "V", status: "" },

    sidebarWidth: 360,

    sidebarCollapsed: false,

    customOrder: [],

    memberProfile: null,

    peerKeyChangePrompt: null,

    peerKeyChangeNotice: null,

    e2eeSelfKeyMismatch: null,

    e2eeSelfKeyDialogOpen: false,

    e2eeSelfKeyUnverified: null,

    loadingChats: false,

    loadingMessages: false,

    indexing: null,

    readDisabledMids: {},

    stickerFavorites: [],

    preferencesReady: false,

    blockedMids: [],

    lockedChatMids: [],

    notice: null,

    announcements: {},

    readWatermarks: {},
  };
}
