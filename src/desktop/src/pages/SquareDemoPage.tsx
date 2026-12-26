import { useEffect, useState } from "react";
import { changeUiLanguage } from "@/i18n";
import { api } from "@/api/client";
import { useStore } from "@/lib/store";
import { useAuthStore } from "@/stores/authStore";
import { VylineApp } from "./VylineApp.js";
import { demoChats, demoMessages, demoSelf, demoSettings } from "@/demo/demoData";

const DEMO_MID = "u00000000000000000000000000000001";
const TOS_CONSENT_KEY = "vyline:tos-consent-v4";

const MY_MID = "sqm0000000000000000000000000000001";
const M_NEKO = "sqm0000000000000000000000000000002";
const M_USA = "sqm0000000000000000000000000000003";
const M_KUMA = "sqm0000000000000000000000000000004";

const DEMO_SQUARE = { mid: "sqz0000000000000000000000000000001", name: "ねずみスクエア" };
const DEMO_ROOM = {
  id: "sqc0000000000000000000000000000001",
  name: "雑談ルーム",
  parentSquareId: DEMO_SQUARE.mid,
};

const day = 24 * 60 * 60 * 1000;
const hour = 60 * 60 * 1000;
const minute = 60 * 1000;
const now = Date.now();

const DEMO_MESSAGES = [
  {
    message: {
      id: "m01",
      from: M_NEKO,
      text: "昨日の定例のメモ、ノートにまとめておきました",
      createdTime: now - day - hour,
      contentType: "NONE",
    },
  },
  {
    message: {
      id: "m02",
      from: M_NEKO,
      text: "あとで確認しておいてください",
      createdTime: now - day - hour + 2 * minute,
      contentType: "NONE",
    },
  },
  {
    message: {
      id: "m03",
      from: MY_MID,
      text: "ありがとうございます！見ておきます",
      createdTime: now - day - hour + 5 * minute,
      contentType: "NONE",
    },
  },
  {
    message: {
      id: "m04",
      from: M_USA,
      text: "おはようございます",
      createdTime: now - 3 * hour,
      contentType: "NONE",
    },
  },
  {
    message: {
      id: "m05",
      from: MY_MID,
      text: "おはようございます！今日はリリース日ですね",
      createdTime: now - 3 * hour + minute,
      contentType: "NONE",
    },
  },
  {
    message: {
      id: "m06",
      from: MY_MID,
      text: "夕方までに確認お願いします",
      createdTime: now - 3 * hour + 2 * minute,
      contentType: "NONE",
    },
  },
  {
    message: {
      id: "m07",
      from: M_KUMA,
      createdTime: now - 2 * hour,
      contentType: "STICKER",
      contentMetadata: { STKID: "28935363", STKPKGID: "2000006" },
    },
  },
  {
    message: {
      id: "m08",
      from: M_NEKO,
      text: "新機能のフィードバックはスレッドに集約します",
      createdTime: now - hour,
      contentType: "NONE",
    },
    threadInfo: { chatThreadMid: "th000000000000000000000000000001", threadRoot: true },
  },
];

const DEMO_MEMBERS = [
  { squareMemberMid: MY_MID, displayName: "ねずみ", role: 1 },
  { squareMemberMid: M_NEKO, displayName: "ねこ", role: 0 },
  { squareMemberMid: M_USA, displayName: "うさぎ", role: 0 },
  { squareMemberMid: M_KUMA, displayName: "くま", role: 2 },
];

/**
 * OpenChat(Square) の見た目確認用デモ。画面は本番の VylineApp をそのまま描画し、
 * ストアのデータと Square API だけをデモ用に差し替える（デモ専用の画面は作らない）。
 */
export function SquareDemoPage() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const line = api.line as unknown as Record<string, unknown>;
    const settingsApi = api.settings as unknown as Record<string, unknown>;
    const original = {
      squareStatus: line.squareStatus,
      squareEnable: line.squareEnable,
      squareDisable: line.squareDisable,
      squareOverview: line.squareOverview,
      squareCreate: line.squareCreate,
      squareSearch: line.squareSearch,
      squareMarkRead: line.squareMarkRead,
      squareReact: line.squareReact,
      squareMediaPreview: line.squareMediaPreview,
      squareCreateAnnouncement: line.squareCreateAnnouncement,
      squareDeleteAnnouncement: line.squareDeleteAnnouncement,
      squareThreadJoin: line.squareThreadJoin,
      squareThreadSendMessage: line.squareThreadSendMessage,
      squareMessages: line.squareMessages,
      squareSendMessage: line.squareSendMessage,
      squareSendSticker: line.squareSendSticker,
      squareMembers: line.squareMembers,
      squareAnnouncements: line.squareAnnouncements,
      squareInvitation: line.squareInvitation,
      squareThreadContext: line.squareThreadContext,
      getProfile: line.getProfile,
    };
    const originalSettingsAccount = settingsApi.account;
    const messages = [...DEMO_MESSAGES];
    Object.assign(line, {
      squareMessages: async () => ({
        ok: true,
        roomId: DEMO_ROOM.id,
        mySquareMemberMid: MY_MID,
        messages: [...messages],
        continuationToken: null,
        threadMid: null,
      }),
      squareSendMessage: async (
        _accountId: string,
        _roomId: string,
        _operationId: string,
        text: string,
      ) => {
        messages.push({
          message: {
            id: `demo-sent-${Date.now()}`,
            from: MY_MID,
            text,
            createdTime: Date.now(),
            contentType: "NONE",
          },
        });
        return { ok: true };
      },
      squareSendSticker: async (
        _accountId: string,
        _roomId: string,
        _operationId: string,
        _packageId: string,
        stickerId: string,
      ) => {
        messages.push({
          message: {
            id: `demo-sticker-${Date.now()}`,
            from: MY_MID,
            createdTime: Date.now(),
            contentType: "NONE",
            contentMetadata: { STKID: stickerId, STKPKGID: _packageId },
          },
        });
        return { ok: true };
      },
      squareStatus: async () => ({ ok: true, enabled: true }),
      squareEnable: async () => ({ ok: true }),
      squareDisable: async () => ({ ok: true }),
      squareOverview: async () => ({
        ok: true,
        squares: [{ mid: DEMO_SQUARE.mid, name: DEMO_SQUARE.name }],
        rooms: [DEMO_ROOM],
      }),
      squareMembers: async () => ({ ok: true, members: DEMO_MEMBERS, continuationToken: null }),
      squareAnnouncements: async () => ({ ok: true, announcements: [] }),
      squareInvitation: async () => ({ ok: true, invitationURL: "https://line.me/ti/g2/demo" }),
      squareThreadContext: async () => ({ ok: true, membershipState: 1 }),
      squareCreate: async (_accountId: string, name: string) => ({
        ok: true,
        square: { mid: DEMO_SQUARE.mid, name: DEMO_SQUARE.name },
        room: { id: `demo-room-${Date.now()}`, name, parentSquareId: DEMO_SQUARE.mid },
      }),
      squareSearch: async () => ({ ok: true, squares: [] }),
      squareMarkRead: async () => ({ ok: true }),
      squareReact: async () => ({ ok: true }),
      squareMediaPreview: async () => null,
      squareCreateAnnouncement: async () => ({ ok: true }),
      squareDeleteAnnouncement: async () => ({ ok: true }),
      squareThreadJoin: async () => ({ ok: true }),
      squareThreadSendMessage: async () => ({ ok: true }),
      // VylineApp のプロフィール取得を通すためのモック
      getProfile: async () => ({ ok: true, profile: { mid: DEMO_MID } }),
    });
    // VylineApp のセットアップ確認を通すためのモック（完了済みとして返す）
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
        activeChatId: null,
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
      if (cancelled) return;
      setReady(true);
      // 本番と同じ導線で OpenChat を開く (ChatShell の vyline:square-room listener)
      setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent("vyline:square-room", {
            detail: { id: DEMO_ROOM.id, name: DEMO_ROOM.name, squareName: DEMO_SQUARE.name },
          }),
        );
      }, 100);
    });
    return () => {
      cancelled = true;
      Object.assign(line, original);
      settingsApi.account = originalSettingsAccount;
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
      <div className="pointer-events-none fixed bottom-28 right-4 z-50 sm:bottom-auto sm:right-6 sm:top-5 rounded-full border border-emerald-300/30 bg-emerald-950/90 px-3 py-1.5 text-[11px] font-semibold tracking-wide text-emerald-100 shadow-xl backdrop-blur">
        DEMO MODE ON · 仮データのみ · 実アカウント接続なし
      </div>
      <VylineApp />
    </>
  );
}
