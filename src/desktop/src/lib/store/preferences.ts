/**
 * サーバーに保存する設定 (lib/preferences.ts) の読み書き のスライス。
 *
 * 変えた項目は、まずブラウザの写しに残してから送る。送れなければ、つながったときに送り直す。
 * サーバーの値を読めるまで `preferencesReady` は false で、その間は既読を自動で送らない。
 */

import type { Preferences } from "@vyline/types";
import { THEME_PRESETS } from "@vyline-dev/themes";
import { api } from "../../api/client.js";
import { changeUiLanguage } from "../../i18n/index.js";
import { getPersistedValue, setPersistedValue } from "../indexedDbStorage.js";
import {
  mergePreferences,
  readLegacyPreferences,
  SERVER_SETTINGS,
  withoutSaved,
} from "../preferences.js";
import { createDefaultSettings } from "./initialState.js";
import { chatPreferences, sessionOpenedChats, windowInView } from "./runtime.js";
import type { State, StoreGet, StoreSet } from "./state.js";

const SAVE_DELAY_MS = 300;
const RETRY_MS = 5_000;
const MAX_RETRY_MS = 60_000;

/** ブラウザに残す写し。背景画像は大きいので、別のキーに置く。 */
type Copy = {
  /** 画面に出している値。`pending` を含む。 */
  preferences: Preferences;
  /** まだサーバーに保存できていない変更 */
  pending: Preferences;
  /** 前の版の設定をサーバーへ写し終えたか */
  imported: boolean;
};
type ImageCopy = { image: string; updatedAt: number | null; pending: boolean };

type Session = Copy & {
  accountId: string;
  mid: string | null;
  chatImage: ImageCopy;
  ready: boolean;
  /** 写しがあったか、サーバーから読めたか。どちらも無いうちは画面を変えない。 */
  known: boolean;
  opened: Promise<void>;
  /** 読み込みと保存は 1 つずつ行う。重なると、古い応答が新しい変更を消す。 */
  queue: Promise<void>;
  timer: ReturnType<typeof setTimeout> | null;
  retryMs: number;
};

const copyKey = (accountId: string) => `vyline:preferences:${accountId}`;
const imageKey = (accountId: string) => `vyline:chat-image:${accountId}`;
/** 送り直しても通らない応答 (形が合わない・大きすぎる) */
const isRejected = (status: number) => status === 400 || status === 413;

export function createPreferencesSlice(
  set: StoreSet,
  get: StoreGet,
): Pick<
  State,
  | "openPreferences"
  | "connectPreferences"
  | "refreshPreferences"
  | "savePreferences"
  | "saveChatImage"
> {
  let current: Session | null = null;
  // 切り替えた後も、前のアカウントの保存を続ける。開き直したときは同じものを使う。
  const sessions = new Map<string, Session>();

  const keep = (session: Session) => {
    const { preferences, pending, imported } = session;
    void setPersistedValue<Copy>(copyKey(session.accountId), { preferences, pending, imported });
  };
  const keepImage = (session: Session) =>
    void setPersistedValue(imageKey(session.accountId), session.chatImage);

  /** 画面に反映する。 */
  const apply = (session: Session) => {
    if (session !== current || !session.known) return;
    const { preferences, chatImage } = session;
    const becameReady = session.ready && !get().preferencesReady;
    const before = get().settings.readReceipts;
    chatPreferences.current = preferences.chats ?? {};
    set((st) => {
      const defaults = createDefaultSettings();
      return {
        settings: {
          ...st.settings,
          ...Object.fromEntries(
            SERVER_SETTINGS.map((key) => [key, preferences[key] ?? defaults[key]]),
          ),
        },
        theme: {
          ...(preferences.theme ?? THEME_PRESETS[0]!),
          ...(chatImage.image ? { chatImage: chatImage.image } : {}),
        },
        chats: st.chats.map(withChatPreferences),
        customOrder: preferences.customOrder?.length ? preferences.customOrder : st.customOrder,
        readDisabledMids: Object.fromEntries(
          Object.entries(preferences.chats ?? {})
            .filter(([, chat]) => chat.readDisabled)
            .map(([id]) => [id, true]),
        ),
        stickerFavorites: preferences.stickerFavorites ?? [],
        preferencesReady: session.ready,
      };
    });
    const { activeChatId, settings } = get();
    void changeUiLanguage(settings.uiLanguage).catch(() => undefined);
    // 設定を読めるまで止めていた既読を送る。
    if (
      (becameReady || !before) &&
      activeChatId &&
      sessionOpenedChats.has(activeChatId) &&
      windowInView()
    ) {
      void get().markChatRead(activeChatId);
    }
  };

  const receive = (session: Session, preferences: Preferences) => {
    const next = mergePreferences(preferences, session.pending);
    const changed = !session.ready || JSON.stringify(next) !== JSON.stringify(session.preferences);
    session.preferences = next;
    session.known = session.ready = true;
    keep(session);
    if (changed) apply(session);
  };

  /** 前の版でブラウザに保存した設定を、1 回だけサーバーへ写す。元の値は残す。 */
  const importLegacy = async (session: Session, mid: string) => {
    const legacy = await readLegacyPreferences(session.accountId);
    if (legacy) {
      const result = await api.settings.importPreferences(mid, legacy.preferences);
      if (!result.ok) throw new Error(result.error);
      if (legacy.chatImage) {
        const response = await api.settings.saveChatImage(mid, legacy.chatImage, true);
        if (!response.ok && !isRejected(response.status)) throw new Error("image not imported");
      }
    }
    session.imported = true;
    keep(session);
  };

  const pull = async (session: Session, mid: string) => {
    if (!session.imported) await importLegacy(session, mid);
    const result = await api.settings.preferences(mid);
    if (!result.ok) throw new Error(result.error);
    const { chatImage } = session;
    if (!chatImage.pending && result.chatImageUpdatedAt !== chatImage.updatedAt) {
      const loaded = await api.settings.chatImage(mid);
      if (!loaded.ok) throw new Error(loaded.error);
      if (session.chatImage === chatImage) {
        session.chatImage = { image: loaded.image, updatedAt: loaded.updatedAt, pending: false };
        keepImage(session);
        receive(session, result.preferences);
        return apply(session);
      }
    }
    receive(session, result.preferences);
  };

  const push = async (session: Session, mid: string) => {
    while (Object.keys(session.pending).length) {
      const all = session.pending;
      const response = await api.settings.savePreferences(mid, all);
      if (response.ok) {
        session.pending = withoutSaved(session.pending, all);
        receive(session, (await response.json()).preferences);
        continue;
      }
      if (!isRejected(response.status)) throw new Error("not saved");
      // 断られたら 1 項目ずつ送り、通らない項目だけをサーバーの値に戻す。
      for (const [key, value] of Object.entries(all)) {
        const one: Preferences = { [key]: value };
        const { ok, status } = await api.settings.savePreferences(mid, one);
        if (!ok && !isRejected(status)) throw new Error("not saved");
        session.pending = withoutSaved(session.pending, one);
      }
      await pull(session, mid);
    }
    const { chatImage } = session;
    if (!chatImage.pending) return;
    const response = await api.settings.saveChatImage(mid, chatImage.image);
    if (!response.ok && !isRejected(response.status)) throw new Error("image not saved");
    const updatedAt = response.ok ? (await response.json()).updatedAt : null;
    if (session.chatImage !== chatImage) return;
    session.chatImage = { ...chatImage, updatedAt, pending: false };
    keepImage(session);
    if (!response.ok) await pull(session, mid);
  };

  const schedule = (session: Session, delay: number, load = false) => {
    if (session.timer) clearTimeout(session.timer);
    session.timer = setTimeout(() => void sync(session, load), delay);
  };

  /** `load` ならサーバーの値も読み直す。失敗したら、間を空けて繰り返す。 */
  const sync = (session: Session, load: boolean): Promise<void> => {
    if (session.timer) clearTimeout(session.timer);
    session.timer = null;
    session.queue = session.queue.then(async () => {
      const { mid } = session;
      if (!mid) return;
      try {
        if (load || !session.ready) await pull(session, mid);
        await push(session, mid);
        session.retryMs = RETRY_MS;
      } catch {
        schedule(session, session.retryMs, load);
        session.retryMs = Math.min(session.retryMs * 2, MAX_RETRY_MS);
      }
    });
    return session.queue;
  };

  const open = (accountId: string): Session => {
    const session: Session = {
      accountId,
      mid: null,
      preferences: {},
      pending: {},
      imported: false,
      chatImage: { image: "", updatedAt: null, pending: false },
      ready: false,
      known: false,
      opened: Promise.resolve(),
      queue: Promise.resolve(),
      timer: null,
      retryMs: RETRY_MS,
    };
    session.opened = (async () => {
      const [copy, image] = await Promise.all([
        getPersistedValue<Copy>(copyKey(accountId)),
        getPersistedValue<ImageCopy>(imageKey(accountId)),
      ]);
      if (image && !session.chatImage.pending) session.chatImage = image;
      if (!copy) return;
      // 読み込みを待つ間に変えた項目を優先する。
      session.preferences = mergePreferences(copy.preferences, session.pending);
      session.pending = mergePreferences(copy.pending, session.pending);
      session.imported = copy.imported;
      session.known = true;
      apply(session);
    })();
    return session;
  };

  return {
    openPreferences: (accountId) => {
      if (!accountId) {
        current = null;
        chatPreferences.current = {};
        return;
      }
      if (current?.accountId !== accountId) {
        const existing = sessions.get(accountId);
        // 離れている間にほかの端末で変わったかもしれない。サーバーを読むまで既読を止める。
        if (existing) existing.ready = false;
        current = existing ?? open(accountId);
        sessions.set(accountId, current);
        chatPreferences.current = current.preferences.chats ?? {};
      }
      apply(current);
    },

    connectPreferences: async (accountId, mid) => {
      if (current?.accountId !== accountId) get().openPreferences(accountId);
      const session = current!;
      session.mid = mid;
      await session.opened;
      await sync(session, true);
    },

    refreshPreferences: async () => {
      if (current?.mid) await sync(current, true);
    },

    savePreferences: (changes) => {
      const session = current;
      if (!session || get().demoMode) return;
      session.pending = mergePreferences(session.pending, changes);
      session.preferences = mergePreferences(session.preferences, changes);
      chatPreferences.current = session.preferences.chats ?? {};
      void session.opened.then(() => keep(session));
      if (session.ready) schedule(session, SAVE_DELAY_MS);
    },

    saveChatImage: (image) => {
      const session = current;
      if (!session || get().demoMode || session.chatImage.image === image) return;
      session.chatImage = { image, updatedAt: session.chatImage.updatedAt, pending: true };
      void session.opened.then(() => keepImage(session));
      if (session.ready) schedule(session, SAVE_DELAY_MS);
    },
  };
}

/** 一覧のトークに、保存してある設定を重ねる。 */
export function withChatPreferences<T extends { id: string }>(chat: T) {
  const saved = chatPreferences.current[chat.id];
  return {
    ...chat,
    pinned: saved?.pinned ?? false,
    muted: saved?.muted ?? false,
    hidden: saved?.hidden ?? false,
    localName: saved?.localName || undefined,
  };
}
