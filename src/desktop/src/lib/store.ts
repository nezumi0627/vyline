/**
 * store.ts — Zustand ストアのコンポジションルート。
 *
 * 実装は lib/store/ 以下のモジュールに分割されている:
 * - state.ts        State 型とスライス用 set/get 型
 * - initialState.ts 初期 state とデフォルト設定
 * - runtime.ts      セッション内の揮発キャッシュ (既読/ポーリング/デバウンス)
 * - readWatermarks.ts 既読ウォーターマーク計算と遅延着信の未読解決
 * - messageUtils.ts メッセージ整形・プレビュー等の純粋ヘルパー
 * - display.ts      表示・ソートの純粋ユーティリティ
 * - <slice>.ts      actions (account/chatActivation/preferences/prefs/hydrate/send/
 *                   readReceipts/refresh/incoming/polling)
 *
 * UPDATE_NOTES は scripts/bump-version.ts / check-version-consistency.ts が
 * このファイルの本文を正規表現で読むため、ここにインラインで残す。
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { tr as uiText } from "../i18n/index.js";
import { indexedDbPersistStorage } from "./indexedDbStorage.js";
import { THEME_PRESETS } from "@vyline-dev/themes";
import { looksLikeMid } from "./mappers.js";
import type { Chat } from "./store-types.js";
import type { State } from "./store/state.js";
import { createInitialState } from "./store/initialState.js";
import { createAccountSlice } from "./store/account.js";
import { createE2EESelfKeySlice } from "./store/e2eeSelfKey.js";
import { createChatActivationSlice } from "./store/chatActivation.js";
import { createPreferencesSlice } from "./store/preferences.js";
import { createPrefsSlice } from "./store/prefs.js";
import { createHydrateSlice } from "./store/hydrate.js";
import { createSendSlice } from "./store/send.js";
import { createReadReceiptsSlice } from "./store/readReceipts.js";
import { createRefreshSlice } from "./store/refresh.js";
import { createIncomingSlice } from "./store/incoming.js";
import { createPollingSlice } from "./store/polling.js";
import { sessionOpenedChats } from "./store/runtime.js";
import { PRODUCT_VERSION } from "./productVersion.js";

export type { Chat, ChatSort, Message, Member, VyTheme } from "./store-types.js";

export const UPDATE_NOTES = {
  version: PRODUCT_VERSION,
  title: `Vyline ${PRODUCT_VERSION} — アイコン刷新と API の整理、セキュリティ修正`,
  items: [
    "オープンチャットは現在サポート対象外です。ご利用の際は、仕組みを十分にご理解いただける方、または問題が生じた際にご自身で修正できる方に限らせていただきますようお願いいたします。なお、現在は対応の予定がございません。ご了承ください。",
    "画面とサーバーの API の型を共有し、エラーの表示を改善しました",
    "アイコンを新しい SVG セットに置き換え、絵文字で描いていた部分もアイコンにしました",
    "API の説明をサーバーのコードから自動生成するように変更しました。URL は同じです",
    "セキュリティの問題 3 件を修正しました",
    "Linux の配布版で、ブラウザを開けなくても起動を続けるように修正しました",
  ],
};

export const useStore = create<State>()(
  persist(
    (set, get) => ({
      ...createInitialState(),
      ...createAccountSlice(set, get),
      ...createE2EESelfKeySlice(set, get),
      ...createChatActivationSlice(set, get),
      ...createPreferencesSlice(set, get),
      ...createPrefsSlice(set, get),
      ...createHydrateSlice(set, get),
      ...createSendSlice(set, get),
      ...createReadReceiptsSlice(set, get),
      ...createRefreshSlice(set, get),
      ...createIncomingSlice(set, get),
      ...createPollingSlice(set, get),
    }),
    {
      name: "vyline:store",
      storage: indexedDbPersistStorage,
      skipHydration: true,
      partialize: (s) => ({
        serverPreferences: true, // lib/preferences.ts が、前の版の中身と見分ける
        showManualWhatsNew: s.showManualWhatsNew,
        theme: s.theme,
        settings: s.settings,
        sidebarWidth: s.sidebarWidth,
        customOrder: s.customOrder,
        drafts: s.drafts,
        draftSticons: s.draftSticons,
        draftMentions: s.draftMentions,
        seenUpdateVersion: s.seenUpdateVersion,
        readDisabledMids: s.readDisabledMids,
        blockedMids: s.blockedMids,
        lockedChatMids: s.lockedChatMids,
        readWatermarks: s.readWatermarks,
        chats: s.chats.map((c) => ({
          id: c.id,
          pinned: c.pinned,
          muted: c.muted,
          hidden: c.hidden,
          localName: c.localName,
          name: c.name && !looksLikeMid(c.name) ? c.name : undefined,
          avatarUrl: c.avatarUrl,
        })),
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        if (state.showManualWhatsNew) state.screen = "settings";
        state.settings.receiveBetaUpdates ??= false;
        state.settings.updateNotificationsEnabled ??= true;
        // Keep chat selection transient: restarting the browser restores the roster,
        // but must not reopen a conversation or fetch its message history.
        state.activeChatId = null;
        state.messages = [];
        state.initialChatScrollMessageId = null;
        state.initialChatScrollUnreadCount = 0;
        state.initialChatScrollPending = false;
        state.initialChatScrollMode = null;
        state.settings.animationMode ??= "vyline";
        if (
          ![
            "system",
            "ja",
            "en",
            "zh-TW",
            "zh-CN",
            "id",
            "ko",
            "es",
            "fr",
            "de",
            "pt-BR",
            "vi",
            "th",
          ].includes(state.settings.uiLanguage)
        ) {
          state.settings.uiLanguage = "system";
        }
        const unseen = state.seenUpdateVersion !== UPDATE_NOTES.version;
        state.showUpdateNote = unseen;
        if (state.theme) {
          const match =
            THEME_PRESETS.find((p) => p.id === state.theme.id) ??
            THEME_PRESETS.find(
              (p) =>
                p.accent === state.theme.accent &&
                p.bg === state.theme.bg &&
                p.msgOut === state.theme.msgOut,
            );
          if (match) state.theme = { ...match, ...state.theme, id: match.id, name: match.name };
        }
        state.screen = "hub";
      },
    },
  ),
);

// ブラウザの戻る/進むでチャット履歴をたどる
if (
  typeof window !== "undefined" &&
  !(window as unknown as { __vyPopstateBound?: boolean }).__vyPopstateBound
) {
  (window as unknown as { __vyPopstateBound?: boolean }).__vyPopstateBound = true;
  window.addEventListener("popstate", (e) => {
    const id = (e.state as { chatId?: string } | null)?.chatId ?? null;
    useStore.getState()._activateChat(id ?? "", { history: false });
  });
}

export function displayName(chat: Chat, streamerMode: boolean): string {
  if (streamerMode && useStore.getState().settings.streamerMaskNames)
    return uiText(chat.type === "group" ? "グループ" : "友だち");
  if (chat.isSelf) return "Keepメモ";
  const n = chat.localName || chat.name;
  if (!n || looksLikeMid(n)) return uiText(chat.type === "group" ? "グループ" : "友だち");
  return n;
}

export function memberDisplayName(name: string, streamerMode: boolean): string {
  if (streamerMode && useStore.getState().settings.streamerMaskNames) return "メンバー";
  if (!name || looksLikeMid(name)) return "メンバー";
  return name;
}

export function memberGlyph(glyph: string, streamerMode: boolean): string {
  return shouldMaskStreamerAvatars(streamerMode) ? "•" : glyph;
}

export function shouldMaskStreamerAvatars(streamerMode: boolean): boolean {
  return streamerMode && useStore.getState().settings.streamerMaskAvatars;
}

// ウィンドウがフォーカス/可視になったらアクティブチャットの既読を再送（Desktop 準拠）
if (typeof window !== "undefined") {
  const resendReadOnFocus = () => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    const st = useStore.getState();
    const id = st.activeChatId;
    // ほかの端末で既読を切ったかもしれない。読み直すまで送らず、読めたら送る。
    void st.refreshPreferences();
    // readReceipts / readDisabledMids のゲートは markChatRead 内部にある。
    // ここで除外すると、非表示中に積み上がった未読が復帰後もローカルで消えない。
    if (id && sessionOpenedChats.has(id)) {
      void st.markChatRead(id);
    }
  };
  window.addEventListener("focus", resendReadOnFocus);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", resendReadOnFocus);
  }
}

// 公開 API の再エクスポート (既存 importer は lib/store.js のまま)
export { accountDraftKey } from "./store/runtime.js";
export { resolveDeferredPeerMessages } from "./store/readWatermarks.js";
export {
  resolveChatToOpen,
  commonGroupsWith,
  sortChats,
  CHAT_SORT_LABELS,
  serializeTheme,
  formatTime,
} from "./store/display.js";
export { THEME_PRESETS };
