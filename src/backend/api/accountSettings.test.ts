import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { exportHandoff } from "../service/handoffService.js";
import { closeSqlite, sqlite } from "../storage/sqlite.js";
import { accountSettingsRouter } from "./accountSettings.js";
import { handoffRouter } from "./handoff.js";

const mid = "u1234567890abcdef1234567890abcdef";
const previous = process.env.VYLINE_DATA_DIR;
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "vyline-settings-"));
  closeSqlite();
  process.env.VYLINE_DATA_DIR = dir;
});
afterAll(async () => {
  closeSqlite();
  if (previous === undefined) delete process.env.VYLINE_DATA_DIR;
  else process.env.VYLINE_DATA_DIR = previous;
  await rm(dir, { recursive: true, force: true });
});

/** 選択肢に無い値・型の違う値と、合う値・知らない項目が混ざった設定 */
const broken = {
  displayName: "Alice",
  theme: { preset: "mint", mode: "dark" },
  notifications: { enabled: false, sounds: "loud", old: "a" },
  layout: { initialTab: "album", compact: true },
  privacy: { showReadReceipts: false, includeMessageTextInLogs: true },
  performance: { reducedMotion: true, maxCachedMessages: 60 },
  debug: "on",
  auth: { tokenRefreshLeadSeconds: "60" },
  setup: { completed: false, step: 2 },
  future: { a: 1 },
};
const repaired = {
  displayName: "Alice",
  notifications: { enabled: false, sounds: true, old: "a" },
  layout: { initialTab: "home" },
  privacy: { includeMessageTextInLogs: false },
  performance: { maxCachedMessages: 60 },
  debug: { enabled: true, retentionDays: 14, level: "info", allowAutoShare: false },
  auth: { tokenRefreshLeadSeconds: 604800 },
  future: { a: 1 },
};

/** 画面と同じに、受けた設定を丸ごと送り返す。 */
async function passSetup() {
  const loaded = await accountSettingsRouter.request(`/${mid}`);
  const { settings } = (await loaded.json()) as { settings: object };
  expect(settings).toMatchObject(repaired);
  const saved = await accountSettingsRouter.request(`/${mid}/setup`, {
    method: "PATCH",
    body: JSON.stringify({ step: 3, settings }),
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({
    settings: { ...repaired, setup: { completed: false, step: 3 } },
  });
}

test("形に合わない値が保存されていても、その項目だけを既定値にして初期設定を続けられる", async () => {
  const path = join(dir, "accounts", mid, "settings.json");
  await mkdir(join(dir, "accounts", mid), { recursive: true });
  await Bun.write(path, JSON.stringify(broken));
  await passSetup();
  expect(await Bun.file(path).json()).toEqual(broken); // 元のファイルは残す
});

test.each(["overwrite", "merge"])(
  "引き継ぎ (%s) で形に合わない値を取り込んでも続けられる",
  async (mode) => {
    const { manifest } = await exportHandoff(mid);
    const data = Buffer.from(JSON.stringify(broken));
    const sha256 = createHash("sha256").update(data).digest("hex");
    const files = [{ path: "settings.json", sha256, size: data.byteLength }];
    const archive = await new Bun.Archive(
      { "manifest.json": JSON.stringify({ ...manifest, files }), "settings.json": data },
      { format: "zip" },
    ).bytes();
    const imported = await handoffRouter.request(`/${mid}/import`, {
      method: "POST",
      body: JSON.stringify({ archiveBase64: Buffer.from(archive).toString("base64"), mode }),
    });
    expect(imported.status).toBe(200);
    await passSetup();
  },
);

type Body = { preferences: Record<string, unknown>; chatImageUpdatedAt: number | null };
const other = "uabcdef1234567890abcdef1234567890";
const chatMid = "c1234567890abcdef1234567890abcdef";
const send = async (method: string, path: string, body?: unknown) => {
  const response = await accountSettingsRouter.request(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as Body };
};
const preferences = async (of: string) =>
  (await send("GET", `/${of}/preferences`)).body.preferences;

test("前の版の settings.json の値は、ブラウザから最初に写す値と、新しく保存した値で置き換わる", async () => {
  // 上のテストで取り込んだ settings.json の値
  expect(await preferences(mid)).toEqual({ readReceipts: false, animationMode: "none" });
  await send("PATCH", `/${mid}/preferences`, { animationMode: "feather" });
  const first = await send("POST", `/${mid}/preferences/import`, {
    preferences: {
      readReceipts: true,
      animationMode: "vyline",
      chatSort: "unread",
      chats: { [chatMid]: { pinned: true, localName: "A" } },
    },
  });
  const expected = {
    readReceipts: true,
    animationMode: "feather",
    chatSort: "unread",
    chats: { [chatMid]: { pinned: true, localName: "A" } },
  };
  expect(first.body.preferences).toEqual(expected);
  // 2 台目のブラウザ: もうある項目は変えず、無い項目だけを足す。
  const second = await send("POST", `/${mid}/preferences/import`, {
    preferences: {
      readReceipts: false,
      chatSort: "custom",
      bubbleTail: false,
      chats: { [chatMid]: { pinned: false, muted: true } },
    },
  });
  expect(second.body.preferences).toEqual({
    ...expected,
    readReceipts: false, // 1 台でも切っていれば切る
    bubbleTail: false,
    chats: { [chatMid]: { pinned: true, localName: "A", muted: true } },
  });
  // 本人がオンに戻した後は、残りの端末から写しても戻さない。
  await send("PATCH", `/${mid}/preferences`, { readReceipts: true });
  await send("POST", `/${mid}/preferences/import`, { preferences: { readReceipts: false } });
  expect((await preferences(mid)).readReceipts).toBe(true);
});

test("既読を送らないトークも、どの端末から先に写しても残る", async () => {
  const fresh = "u00000000000000000000000000000001";
  const load = (readDisabled: boolean) =>
    send("POST", `/${fresh}/preferences/import`, {
      preferences: { readReceipts: readDisabled, chats: { [chatMid]: { readDisabled } } },
    });
  await load(false);
  await load(true);
  await load(false);
  expect(await preferences(fresh)).toEqual({
    readReceipts: false,
    chats: { [chatMid]: { readDisabled: true } },
  });
});

test("画面の設定は、アカウントごとに分け、送った項目だけを後から保存した値にする", async () => {
  await Promise.all([
    send("PATCH", `/${other}/preferences`, { chats: { [chatMid]: { pinned: true } } }),
    send("PATCH", `/${other}/preferences`, { chats: { [chatMid]: { muted: true } } }),
    send("PATCH", `/${other}/preferences`, { bubbleTail: true }),
  ]);
  await send("PATCH", `/${other}/preferences`, { bubbleTail: false });
  expect(await preferences(other)).toEqual({
    bubbleTail: false,
    chats: { [chatMid]: { pinned: true, muted: true } },
  });
  expect(await preferences(mid)).toMatchObject({ readReceipts: true, chatSort: "unread" });
});

test("平文への自動切り替えの設定は、アカウントごとに保存し、オン・オフを変えられる", async () => {
  const fresh = "u00000000000000000000000000000002";
  expect(await preferences(fresh)).toEqual({});
  await send("PATCH", `/${fresh}/preferences`, { plainSendAutoFallback: true });
  expect(await preferences(fresh)).toEqual({ plainSendAutoFallback: true });
  await send("PATCH", `/${fresh}/preferences`, { plainSendAutoFallback: false });
  expect(await preferences(fresh)).toEqual({ plainSendAutoFallback: false });
  // ほかのアカウントには影響しない。
  expect(await preferences(other)).not.toMatchObject({ plainSendAutoFallback: expect.anything() });
});

test("形に合わない値は 400 で断り、写すときと保存済みのものは、その項目だけを飛ばす", async () => {
  const before = await preferences(other);
  expect((await send("PATCH", `/${other}/preferences`, { chatSort: "size" })).status).toBe(400);
  expect((await send("PATCH", "/x/preferences", {})).status).toBe(400);
  const imported = await send("POST", `/${other}/preferences/import`, {
    preferences: {
      chatSort: "size",
      linkPreviewLimit: 5,
      chats: { [chatMid]: { hidden: "yes", localName: "B" }, constructor: { pinned: true } },
    },
  });
  expect(imported.status).toBe(200);
  const run = sqlite.query("INSERT OR REPLACE INTO account_settings VALUES (?, ?, ?, 1)");
  run.run(other, "readReceipts", "maybe");
  run.run(other, "theme", '{"id":1}');
  run.run(other, `chat:${chatMid}:readDisabled`, "{");
  run.run(other, `chat:${chatMid}:muted`, "1");
  expect(await preferences(other)).toEqual({
    ...before,
    linkPreviewLimit: 5,
    // 既読の設定が読めないときは、送らないほうにする。
    readReceipts: false,
    chats: {
      [chatMid]: { pinned: true, localName: "B", readDisabled: true },
      constructor: { pinned: true },
    },
  });
  // 画面の設定が壊れていても、アカウントの設定は読める。
  expect((await accountSettingsRouter.request(`/${other}`)).status).toBe(200);
});

test("背景画像は、ほかの設定と分けて保存する", async () => {
  const image = `data:image/png;base64,${"A".repeat(3_000_000)}`;
  expect((await send("GET", `/${mid}/preferences`)).body.chatImageUpdatedAt).toBeNull();
  expect((await send("PUT", `/${mid}/chat-image`, { image })).status).toBe(200);
  await send("PUT", `/${mid}/chat-image`, {
    image: "https://example.com/a.png",
    onlyMissing: true,
  });
  const loaded = await send("GET", `/${mid}/preferences`);
  expect(loaded.body.chatImageUpdatedAt).toBeGreaterThan(0);
  expect(JSON.stringify(loaded.body).length).toBeLessThan(1000);
  expect((await send("GET", `/${mid}/chat-image`)).body).toMatchObject({ image });
  expect((await send("GET", `/${other}/chat-image`)).body).toMatchObject({ image: "" });
});

test("引き継ぎ ZIP に画面の設定と背景画像を入れ、前の版の ZIP では今の設定を変えない", async () => {
  const saved = await preferences(mid);
  const image = await send("GET", `/${mid}/chat-image`);
  const { archiveBase64 } = await exportHandoff(mid);
  const load = (archive: string, mode: string) =>
    handoffRouter.request(`/${mid}/import`, {
      method: "POST",
      body: JSON.stringify({ archiveBase64: archive, mode }),
    });
  const change = {
    chatSort: "recent",
    showBackground: false,
    readReceipts: false,
    chats: { [chatMid]: { readDisabled: true } },
  };
  await send("PATCH", `/${mid}/preferences`, change);
  await send("PUT", `/${mid}/chat-image`, { image: "" });

  expect((await load(archiveBase64, "merge")).status).toBe(200);
  // 既読を送らない設定は、ZIP の値で送るほうに戻さない。
  const refused = { ...saved, readReceipts: false };
  expect(await preferences(mid)).toMatchObject({ ...refused, showBackground: false });
  expect((await send("GET", `/${mid}/chat-image`)).body).toMatchObject({
    image: (image.body as unknown as { image: string }).image,
  });

  expect((await load(archiveBase64, "overwrite")).status).toBe(200);
  expect(await preferences(mid)).toEqual({
    ...refused,
    chats: {
      [chatMid]: { ...(saved.chats as Record<string, object>)[chatMid], readDisabled: true },
    },
  });

  const now = await preferences(mid);
  const { manifest } = await exportHandoff(mid);
  const data = Buffer.from(JSON.stringify(broken));
  const sha256 = createHash("sha256").update(data).digest("hex");
  const files = [{ path: "settings.json", sha256, size: data.byteLength }];
  const old = await new Bun.Archive(
    { "manifest.json": JSON.stringify({ ...manifest, files }), "settings.json": data },
    { format: "zip" },
  ).bytes();
  expect((await load(Buffer.from(old).toString("base64"), "overwrite")).status).toBe(200);
  expect(await preferences(mid)).toEqual(now);
});
