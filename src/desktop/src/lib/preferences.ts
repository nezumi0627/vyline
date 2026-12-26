/**
 * lib/preferences.ts — サーバーに保存する画面の設定の、形をそろえるための関数
 *
 * 保存する項目は backend/service/preferencesSchema.ts で決める。それ以外は端末ごとの設定。
 */
import type { ChatPreferences, Preferences } from "@vyline/types";
import { getPersistedValue, setPersistedValue } from "./indexedDbStorage.js";
import type { Settings, VyTheme } from "./store-types.js";

/** `Settings` のうち、サーバーに保存する項目 */
export const SERVER_SETTINGS = [
  "uiLanguage",
  "readReceipts",
  "plainSendAutoFallback",
  "showReaderList",
  "animationMode",
  "chatSort",
  "bubbleTail",
  "showStatusMessage",
  "showBackground",
  "highQualityImages",
  "mediaAutoSave",
  "linkPreviewLimit",
  "notificationsEnabled",
] as const satisfies ReadonlyArray<keyof Settings & keyof Preferences>;

export const pickServerSettings = (settings: Partial<Settings>): Preferences =>
  Object.fromEntries(
    SERVER_SETTINGS.filter((key) => settings[key] !== undefined).map((key) => [key, settings[key]]),
  );

/** テーマから、別に保存する背景画像を分ける。 */
export function splitTheme({ chatImage, ...theme }: VyTheme) {
  return { theme, chatImage: chatImage ?? "" };
}

/** `changes` にある項目を重ねる。トークごとの設定も、項目ごとに重ねる。 */
export function mergePreferences(base: Preferences, changes: Preferences): Preferences {
  const { chats, ...items } = changes;
  if (!chats) return { ...base, ...items };
  const merged = { ...base.chats };
  for (const [id, chat] of Object.entries(chats)) merged[id] = { ...merged[id], ...chat };
  return { ...base, ...items, chats: merged };
}

/** 保存を終えた項目を取り除く。送っている間に変わった項目は残す。 */
export function withoutSaved(pending: Preferences, saved: Preferences): Preferences {
  const rest = <T extends object>(from: T, done: Partial<T> | undefined) =>
    Object.fromEntries(
      Object.entries(from).filter(
        ([key, value]) => JSON.stringify(done?.[key as keyof T]) !== JSON.stringify(value),
      ),
    ) as T;
  const { chats = {}, ...items } = pending;
  const { chats: savedChats, ...savedItems } = saved;
  const left = Object.entries(chats)
    .map(([id, chat]) => [id, rest<ChatPreferences>(chat, savedChats?.[id])] as const)
    .filter(([, chat]) => Object.keys(chat).length > 0);
  return {
    ...rest<Preferences>(items, savedItems),
    ...(left.length ? { chats: Object.fromEntries(left) } : {}),
  };
}

/** 1 項目ずつ、1 トークずつに分ける。 */
export const splitPreferences = ({ chats = {}, ...items }: Preferences): Preferences[] => [
  ...Object.entries(items).map(([key, value]) => ({ [key]: value })),
  ...Object.entries(chats).map(([id, chat]) => ({ chats: { [id]: chat } })),
];

const LEGACY_KEY = "vyline:preferences-before-server";

/** 設定をブラウザだけに保存していた版の、最後の中身。 */
type LegacySnapshot = {
  savedAt: number;
  accountId?: string | null;
  settings?: Partial<Settings>;
  theme?: VyTheme;
  chats?: Array<{ id: string } & ChatPreferences>;
  customOrder?: string[];
  readDisabledMids?: Record<string, boolean>;
};

/**
 * 前の版の設定を別に写しておく。`vyline:store` は、この後アカウントの設定で上書きされる。
 * この版は `serverPreferences` を付けて書くので、無ければ前の版が書いたもの。前の版に戻してから
 * また更新したときも、写し直す。
 */
export async function keepLegacyPreferences(): Promise<void> {
  type Stored = { state?: Omit<LegacySnapshot, "savedAt"> & { serverPreferences?: true } };
  const state = (await getPersistedValue<Stored>("vyline:store"))?.state;
  if (!state || state.serverPreferences) return;
  let accountId: string | null = null;
  try {
    accountId = JSON.parse(localStorage.getItem("vyline:auth") ?? "{}").state?.activeAccountId;
  } catch {
    /* どのアカウントのトークか分からない。トークごとの設定は写さない。 */
  }
  await setPersistedValue<LegacySnapshot>(LEGACY_KEY, {
    savedAt: Date.now(),
    accountId,
    settings: state.settings ?? {},
    ...(state.theme ? { theme: state.theme } : {}),
    chats: state.chats ?? [],
    customOrder: state.customOrder ?? [],
    readDisabledMids: state.readDisabledMids ?? {},
  });
}

/** このアカウントのためにサーバーへ写す設定。前の版を使っていなければ `null`。 */
export async function readLegacyPreferences(
  accountId: string,
): Promise<{ savedAt: number; preferences: Preferences; chatImage: string } | null> {
  const [legacy, hidden, stickerFavorites] = await Promise.all([
    getPersistedValue<LegacySnapshot>(LEGACY_KEY),
    getPersistedValue<Record<string, string[]>>("vyline:hiddenChatsByAccount"),
    getPersistedValue<Preferences["stickerFavorites"]>(`vyline:stickerFavorites:${accountId}`),
  ]);
  if (!legacy?.settings) return null;
  const { settings, theme } = legacy;
  let preferences: Preferences = {
    ...pickServerSettings(settings),
    ...(theme ? { theme: splitTheme(theme).theme } : {}),
    ...(stickerFavorites ? { stickerFavorites } : {}),
  };
  const add = (id: string, chat: ChatPreferences) => {
    preferences = mergePreferences(preferences, { chats: { [id]: chat } });
  };
  // トークごとの設定は、最後に開いていたアカウントの分だけが残っている。
  if (legacy.accountId === accountId) {
    for (const { id, pinned, muted, hidden: isHidden, localName } of legacy.chats ?? []) {
      if (pinned) add(id, { pinned });
      if (muted) add(id, { muted });
      if (isHidden) add(id, { hidden: isHidden });
      if (localName) add(id, { localName });
    }
    for (const id of Object.keys(legacy.readDisabledMids ?? {})) add(id, { readDisabled: true });
    // 自分で並べ替えていないときも、一覧の順が入っている。
    if (settings.chatSort === "custom" && legacy.customOrder?.length) {
      preferences.customOrder = legacy.customOrder;
    }
  }
  for (const id of hidden?.[accountId] ?? []) add(id, { hidden: true });
  return { savedAt: legacy.savedAt, preferences, chatImage: theme?.chatImage ?? "" };
}
