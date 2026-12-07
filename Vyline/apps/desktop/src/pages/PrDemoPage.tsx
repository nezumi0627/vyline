import { useEffect, useState } from "react";
import { changeUiLanguage } from "@/i18n";
import { api } from "@/api/client";
import { useStore } from "@/lib/store";
import { useAuthStore } from "@/stores/authStore";
import { VylineApp } from "./VylineApp.js";
import { demoChats, demoMessages, demoSelf, demoSettings } from "@/demo/demoData";

const DEMO_MID = "u00000000000000000000000000000001";
const TOS_CONSENT_KEY = "vyline:tos-consent-v4";

/**
 * PR撮影専用のデモ。画面は本番の VylineApp をそのまま描画し、
 * ストアのデータと API だけをデモ用に差し替える（デモ専用の画面は作らない）。
 */
export function PrDemoPage() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const line = api.line as unknown as Record<string, unknown>;
    const settingsApi = api.settings as unknown as Record<string, unknown>;
    const original = {
      squareStatus: line.squareStatus,
      getProfile: line.getProfile,
      settingsAccount: settingsApi.account,
    };
    // デモではバックエンドへ出さない（squareStore を作らせない）
    line.squareStatus = async () => ({ enabled: false });
    // VylineApp のプロフィール取得とセットアップ確認を通すためのモック（完了済みとして返す）
    line.getProfile = async () => ({ ok: true, profile: { mid: DEMO_MID } });
    settingsApi.account = async () => ({ ok: true, settings: { setup: { completed: true } } });
    // VylineApp の同意ゲートを通すため、同意済みフラグをデモの間だけ立てる
    const previousConsent = localStorage.getItem(TOS_CONSENT_KEY);
    localStorage.setItem(TOS_CONSENT_KEY, "1");
    const previousAuth = {
      initialized: useAuthStore.getState().initialized,
      accounts: useAuthStore.getState().accounts,
      activeAccountId: useAuthStore.getState().activeAccountId,
      sessions: useAuthStore.getState().sessions,
    };
    useAuthStore.setState({
      initialized: true,
      accounts: ["demo"],
      activeAccountId: "demo",
      sessions: [
        {
          accountId: "demo",
          savedAt: new Date().toISOString(),
          hasToken: true,
          active: true,
          mid: DEMO_MID,
          displayName: "デモユーザー",
        },
      ],
    });
    const restoreAuth = () => useAuthStore.setState(previousAuth);
    window.addEventListener("beforeunload", restoreAuth);
    const previous = {
      demoMode: useStore.getState().demoMode,
      accountId: useStore.getState().accountId,
      screen: useStore.getState().screen,
      activeChatId: useStore.getState().activeChatId,
      chats: useStore.getState().chats,
      messages: useStore.getState().messages,
      self: useStore.getState().self,
      settings: useStore.getState().settings,
      showUpdateNote: useStore.getState().showUpdateNote,
    };
    void changeUiLanguage("ja").then(() => {
      useStore.setState({
        demoMode: true,
        accountId: "demo",
        screen: "chat",
        activeChatId: "demo-chat-team",
        chats: demoChats,
        messages: demoMessages,
        self: demoSelf,
        settings: demoSettings,
        showUpdateNote: false,
        profileDrawerOpen: false,
        drafts: {},
        draftSticons: {},
        draftMentions: {},
        replyToId: null,
        blockedMids: [],
        announcements: {},
      });
      if (!cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
      line.squareStatus = original.squareStatus;
      line.getProfile = original.getProfile;
      settingsApi.account = original.settingsAccount;
      if (previousConsent === null) localStorage.removeItem(TOS_CONSENT_KEY);
      else localStorage.setItem(TOS_CONSENT_KEY, previousConsent);
      window.removeEventListener("beforeunload", restoreAuth);
      restoreAuth();
      useStore.setState(previous);
      void changeUiLanguage(previous.settings.uiLanguage);
    };
  }, []);

  if (!ready) return null;
  return (
    <>
      <div className="pointer-events-none fixed bottom-28 right-4 z-50 sm:bottom-auto sm:right-6 sm:top-5 rounded-full border border-emerald-300/30 bg-emerald-950/90 px-3 py-1.5 text-[0.65rem] font-semibold tracking-wide text-emerald-100 shadow-xl backdrop-blur">
        DEMO MODE ON · 仮データのみ · 実アカウント接続なし
      </div>
      <VylineApp />
    </>
  );
}
