import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Preferences } from "@vyline/types";
import { accountSettingsRouter } from "../../../backend/api/accountSettings.js";
import { loadPreferences, savePreferences } from "../../../backend/service/preferencesService.js";
import { closeSqlite } from "../../../backend/storage/sqlite.js";

/** 偽の IndexedDB。`records` が、再読み込みの後も残る中身。 */
const records = new Map<string, unknown>();
const reply = (value: unknown) => {
  const request: Record<string, unknown> = { result: value };
  queueMicrotask(() => (request.onsuccess as (() => void) | undefined)?.());
  return request;
};
const database = {
  objectStoreNames: { contains: () => true },
  transaction: () => {
    const transaction: Record<string, unknown> = {
      objectStore: () => ({
        get: (key: string) => reply(structuredClone(records.get(key))),
        put: (value: unknown, key: string) => {
          records.set(key, structuredClone(value));
          queueMicrotask(() => (transaction.oncomplete as () => void)());
        },
      }),
    };
    return transaction;
  },
};
const local = new Map<string, string>();
const globals: Record<string, unknown> = {
  indexedDB: { open: () => reply(database) },
  localStorage: {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => local.set(key, value),
    removeItem: (key: string) => local.delete(key),
  },
  document: undefined,
};
const originals = Object.keys(globals).map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
);
const originalFetch = globalThis.fetch;
const originalDataDir = process.env.VYLINE_DATA_DIR;
let dir: string;
let useStore: typeof import("./store.js").useStore;
let legacy: typeof import("./preferences.js");
let slice: typeof import("./store/preferences.js").createPreferencesSlice;

let online = true;
let calls: string[] = [];
let count = 0;
let mid = "";
let account = "";
const chat = "c1234567890abcdef1234567890abcdef";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "vyline-preferences-"));
  closeSqlite();
  process.env.VYLINE_DATA_DIR = dir;
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  // 設定の API は本物につなぎ、LINE への送信は記録だけする。
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const path = url.split("/api/settings/accounts")[1];
    if (!path) {
      if (String(init?.body).includes("lastMessageId")) calls.push(url);
      return Response.json({ ok: true, lastMessageId: "10", chatMids: [] });
    }
    if (!online) throw new TypeError("fetch failed");
    return accountSettingsRouter.request(path, init);
  }) as typeof fetch;
  ({ useStore } = await import("./store.js"));
  legacy = await import("./preferences.js");
  slice = (await import("./store/preferences.js")).createPreferencesSlice;
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  useStore.getState().setAccountId(null);
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  closeSqlite();
  if (originalDataDir === undefined) delete process.env.VYLINE_DATA_DIR;
  else process.env.VYLINE_DATA_DIR = originalDataDir;
  await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  online = true;
  calls = [];
  account = `account-${++count}`;
  mid = `u${String(count).padStart(32, "0")}`;
  useStore.getState().setAccountId(null);
  useStore.getState().resetSettings();
  await Bun.sleep(1);
  records.clear();
  local.clear();
});

const connect = async () => {
  useStore.getState().setAccountId(account);
  await useStore.getState().connectPreferences(account, mid);
};
const showChats = () =>
  useStore.getState().hydrateLineData({
    profile: null,
    messages: [],
    readyChatId: null,
    contactCache: new Map(),
    chats: [{ mid: chat, name: "グループ", kind: "group", hasMessages: true, lastMessageTime: 1 }],
  });
const shown = () => useStore.getState().chats.find((c) => c.id === chat);
/** ブラウザを開き直す。IndexedDB の中身だけが残る。 */
const reopen = () => {
  useStore.getState().setAccountId(null);
  useStore.setState(slice(useStore.setState, useStore.getState));
  useStore.getState().setAccountId(account);
};

test("新しいブラウザの既定値は、サーバーへ写さない", async () => {
  await legacy.keepLegacyPreferences();
  savePreferences(mid, { readReceipts: false });
  await connect();
  expect(loadPreferences(mid)).toEqual({ readReceipts: false });
  expect(useStore.getState().settings.readReceipts).toBe(false);
  expect(useStore.getState().preferencesReady).toBe(true);
});

test("前の版の設定を 1 回だけ写し、2 台目は無い項目だけを足す。元の値は消さない", async () => {
  const { THEME_PRESETS } = await import("@vyline-dev/themes");
  const old = {
    state: {
      settings: { ...useStore.getState().settings, readReceipts: false, chatSort: "unread" },
      theme: { ...THEME_PRESETS[1], chatImage: "https://example.com/a.png" },
      chats: [{ id: chat, pinned: true, muted: true, localName: "名前" }],
      customOrder: [chat],
      readDisabledMids: { [chat]: true },
    },
    version: 0,
  };
  records.set("vyline:store", old);
  records.set(`vyline:stickerFavorites:${account}`, [
    { type: "sticker", packageId: "1", id: "2", url: "https://example.com/s.png" },
  ]);
  records.set("vyline:hiddenChatsByAccount", { [account]: [chat] });
  local.set("vyline:auth", JSON.stringify({ state: { activeAccountId: account } }));
  await legacy.keepLegacyPreferences();
  await connect();

  const saved = loadPreferences(mid);
  expect(saved).toMatchObject({
    readReceipts: false,
    chatSort: "unread",
    theme: { id: THEME_PRESETS[1]!.id },
    stickerFavorites: [{ id: "2" }],
    chats: {
      [chat]: { pinned: true, muted: true, hidden: true, readDisabled: true, localName: "名前" },
    },
  });
  expect(saved.customOrder).toBeUndefined();
  expect(useStore.getState().theme.chatImage).toBe("https://example.com/a.png");
  expect(records.get("vyline:preferences-before-server")).toMatchObject(old.state);

  // 写した後にサーバーで変わった値を、前の値で戻さない。
  savePreferences(mid, { chatSort: "recent" });
  reopen();
  await connect();
  expect(useStore.getState().settings.chatSort).toBe("recent");
  records.delete(`vyline:preferences:${account}`);
  savePreferences(mid, { readReceipts: true });
  reopen();
  await connect();
  expect(loadPreferences(mid)).toMatchObject({ chatSort: "recent", readReceipts: true });
});

test("トークの設定は、読み直しとアカウントの切り替えの後も残り、ほかのアカウントに混ざらない", async () => {
  await connect();
  showChats();
  const store = useStore.getState();
  store.togglePin(chat);
  store.toggleMute(chat);
  store.setLocalName(chat, "名前");
  store.toggleChatReadDisabled(chat);
  store.setCustomOrder([chat]);
  await Bun.sleep(400);
  expect(loadPreferences(mid).chats?.[chat]).toEqual({
    pinned: true,
    muted: true,
    localName: "名前",
    readDisabled: true,
  });

  store.setAccountId(`${account}-other`);
  await store.connectPreferences(`${account}-other`, `u${"f".repeat(31)}${count}`);
  showChats();
  expect(shown()).toMatchObject({ pinned: false, muted: false });
  expect(useStore.getState().readDisabledMids).toEqual({});

  await connect();
  showChats();
  expect(shown()).toMatchObject({ pinned: true, muted: true, localName: "名前" });
  expect(useStore.getState().readDisabledMids).toEqual({ [chat]: true });
  expect(useStore.getState().customOrder).toEqual([chat]);
});

test("つながらない間の変更はブラウザに残し、開き直した後でも、つながったら送る", async () => {
  await connect();
  online = false;
  useStore.getState().updateSetting("bubbleTail", false);
  await Bun.sleep(400);
  expect(loadPreferences(mid).bubbleTail).toBeUndefined();

  reopen();
  await Bun.sleep(5);
  expect(useStore.getState().settings.bubbleTail).toBe(false);
  // その間に、ほかの端末が別の項目を変えた。
  savePreferences(mid, { showBackground: false });
  online = true;
  await useStore.getState().connectPreferences(account, mid);
  expect(loadPreferences(mid)).toEqual({ bubbleTail: false, showBackground: false });
  expect(useStore.getState().settings.showBackground).toBe(false);
  await useStore.getState().refreshPreferences();
  expect(records.get(`vyline:preferences:${account}`)).toMatchObject({ pending: {} });
});

test("つながらないまま切り替えて戻っても、後の変更を前の変更で戻さない", async () => {
  await connect();
  online = false;
  useStore.getState().updateSetting("linkPreviewLimit", 1);
  useStore.getState().setAccountId(null);
  useStore.getState().setAccountId(account);
  expect(useStore.getState().settings.linkPreviewLimit).toBe(1);
  expect(useStore.getState().preferencesReady).toBe(false);
  useStore.getState().updateSetting("linkPreviewLimit", 2);
  online = true;
  await useStore.getState().connectPreferences(account, mid);
  await Bun.sleep(400);
  expect(loadPreferences(mid).linkPreviewLimit).toBe(2);
});

test("送っている間に変えた項目を、古い応答で戻さない", async () => {
  await connect();
  useStore.getState().updateSetting("linkPreviewLimit", 1);
  const saving = useStore.getState().refreshPreferences();
  useStore.getState().updateSetting("linkPreviewLimit", 7);
  await saving;
  expect(useStore.getState().settings.linkPreviewLimit).toBe(7);
  await Bun.sleep(400);
  expect(loadPreferences(mid).linkPreviewLimit).toBe(7);
});

test("サーバーが断った変更は、サーバーの値に戻し、送り続けない", async () => {
  savePreferences(mid, { linkPreviewLimit: 2 });
  await connect();
  useStore.getState().updateSetting("linkPreviewLimit", 99);
  useStore.getState().updateSetting("bubbleTail", false);
  await Bun.sleep(400);
  expect(useStore.getState().settings.linkPreviewLimit).toBe(2);
  expect(loadPreferences(mid)).toEqual({ linkPreviewLimit: 2, bubbleTail: false });
  expect(records.get(`vyline:preferences:${account}`)).toMatchObject({ pending: {} });
});

test("設定を読めるまでは既読を自動で送らず、読めた後は、その設定に従う", async () => {
  const openWith = async (preferences: Preferences) => {
    savePreferences(mid, preferences);
    online = false;
    useStore.getState().setAccountId(account);
    showChats();
    useStore.setState({
      messages: [
        {
          id: "10",
          chatId: chat,
          authorId: "u-peer",
          kind: "text",
          text: "a",
          createdAt: 1,
          status: "sent",
          read: false,
          messageState: "normal",
        },
      ],
    });
    useStore.getState().openChat(chat);
    await useStore.getState().connectPreferences(account, mid);
    expect(await useStore.getState().markChatRead(chat)).toBe(false);
    expect(calls).toEqual([]);
    online = true;
    await useStore.getState().refreshPreferences();
    await Bun.sleep(1);
  };
  await openWith({ readReceipts: false });
  expect(calls).toEqual([]);

  useStore.getState().setAccountId(null);
  records.clear();
  await openWith({ readReceipts: true, chats: { [chat]: { readDisabled: true } } });
  expect(calls).toEqual([]);

  useStore.getState().setAccountId(null);
  records.clear();
  await openWith({ readReceipts: true, chats: { [chat]: { readDisabled: false } } });
  expect(calls).toHaveLength(1);
});

test("背景画像は別に保存し、ほかの端末で消したら消える", async () => {
  await connect();
  useStore.getState().updateThemeField("chatImage", "https://example.com/b.png");
  await Bun.sleep(400);
  expect(loadPreferences(mid).theme).not.toHaveProperty("chatImage");
  const image = await accountSettingsRouter.request(`/${mid}/chat-image`);
  expect(await image.json()).toMatchObject({ image: "https://example.com/b.png" });
  await accountSettingsRouter.request(`/${mid}/chat-image`, {
    method: "PUT",
    body: JSON.stringify({ image: "" }),
  });
  await useStore.getState().refreshPreferences();
  expect(useStore.getState().theme.chatImage).toBeUndefined();
});
