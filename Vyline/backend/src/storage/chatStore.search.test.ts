import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";

let accountId: string;
let chatMid: string;
let dataDir: string;
let store: typeof import("./chatStore.js");
let closeSqlite: typeof import("./sqlite.js")["closeSqlite"];
const previousDataDir = process.env.VYLINE_DATA_DIR;

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "vyline-message-search-"));
  process.env.VYLINE_DATA_DIR = dataDir;
  store = await import("./chatStore.js");
  ({ closeSqlite } = await import("./sqlite.js"));
  accountId = `search-${crypto.randomUUID()}`;
  chatMid = `u${"a".repeat(32)}`;
  await store.upsertMessages(accountId, chatMid, [
    {
      id: "101",
      chatMid,
      from: "u-peer",
      to: "u-self",
      text: "Hello, durable message search!",
      contentType: "NONE",
      createdTime: 101,
      isMyMessage: false,
      savedAt: new Date().toISOString(),
    },
    {
      id: "102",
      chatMid,
      from: "u-peer",
      to: "u-self",
      text: "another durable record",
      contentType: "NONE",
      createdTime: 102,
      isMyMessage: false,
      savedAt: new Date().toISOString(),
    },
  ]);
});

afterAll(async () => {
  await store?.releaseAccountChatCache(accountId);
  closeSqlite?.();
  if (previousDataDir === undefined) {
    // biome-ignore lint/performance/noDelete: assigning undefined recreates the data-dir bug as a literal path.
    delete process.env.VYLINE_DATA_DIR;
  } else process.env.VYLINE_DATA_DIR = previousDataDir;
  await rm(dataDir, { recursive: true, force: true });
});

test("searches indexed chat text and bounded regular expressions", async () => {
  const textResult = await store.searchStoredMessages(accountId, chatMid, "durable message");
  expect(textResult.messages.map((message) => message.id)).toEqual(["101"]);
  expect(textResult.truncated).toBe(false);

  const regexResult = await store.searchStoredMessages(
    accountId,
    chatMid,
    "^hello.*search!$",
    true,
  );
  expect(regexResult.messages.map((message) => message.id)).toEqual(["101"]);
  expect(regexResult.truncated).toBe(false);
});

test("search reflects edited text after batched FTS sync", async () => {
  const mid = `u${"b".repeat(32)}`;
  const message = {
    id: "201",
    chatMid: mid,
    from: "u-peer",
    to: "u-self",
    text: "zebra bravo avalanche",
    contentType: "NONE",
    createdTime: 201,
    isMyMessage: false,
    savedAt: new Date().toISOString(),
  };
  await store.upsertMessages(accountId, mid, [message]);
  expect(
    (await store.searchStoredMessages(accountId, mid, "bravo")).messages.map((m) => m.id),
  ).toEqual(["201"]);
  // FTS 行の差し替えがチャンク単位の明示メンテナンスで行われることの回帰ガード。
  // 旧トリガでは行ごと、現行では writeStoredMessages 内の syncChatMessagesFts が担う。
  await store.upsertMessages(accountId, mid, [{ ...message, text: "zebra charlie avalanche" }]);
  expect((await store.searchStoredMessages(accountId, mid, "bravo")).messages).toEqual([]);
  expect(
    (await store.searchStoredMessages(accountId, mid, "charlie")).messages.map((m) => m.id),
  ).toEqual(["201"]);
});

test("deleted message leaves the search index", async () => {
  const mid = `u${"c".repeat(32)}`;
  await store.upsertMessages(accountId, mid, [
    {
      id: "202",
      chatMid: mid,
      from: "u-peer",
      to: "u-self",
      text: "uniquedeleteme kayak",
      contentType: "NONE",
      createdTime: 202,
      isMyMessage: false,
      savedAt: new Date().toISOString(),
    },
  ]);
  expect(
    (await store.searchStoredMessages(accountId, mid, "uniquedeleteme")).messages.map((m) => m.id),
  ).toEqual(["202"]);
  await store.markMessageRevoked(accountId, mid, "202");
  expect(await store.deleteRevokedMessage(accountId, mid, "202")).toBe("deleted");
  expect((await store.searchStoredMessages(accountId, mid, "uniquedeleteme")).messages).toEqual([]);
});

test("importChatDb keeps the search index consistent across re-import", async () => {
  const mid = `u${"d".repeat(32)}`;
  const chat = {
    mid,
    name: mid,
    kind: "direct" as const,
    hasMessages: true,
    updatedAt: new Date().toISOString(),
  };
  const message = {
    id: "203",
    chatMid: mid,
    from: "u-peer",
    to: "u-self",
    text: "imported falcon harbor",
    contentType: "NONE",
    createdTime: 203,
    isMyMessage: false,
    savedAt: new Date().toISOString(),
  };
  const data = { meta: {}, chats: { [mid]: chat }, messages: { [mid]: { "203": message } } };
  await store.importChatDb(accountId, data);
  expect(
    (await store.searchStoredMessages(accountId, mid, "falcon")).messages.map((m) => m.id),
  ).toEqual(["203"]);
  await store.importChatDb(accountId, {
    ...data,
    messages: { [mid]: { "203": { ...message, text: "imported gondola harbor" } } },
  });
  expect((await store.searchStoredMessages(accountId, mid, "falcon")).messages).toEqual([]);
  expect(
    (await store.searchStoredMessages(accountId, mid, "gondola")).messages.map((m) => m.id),
  ).toEqual(["203"]);
});

test("rejects unsafe or empty search expressions", async () => {
  await expect(store.searchStoredMessages(accountId, chatMid, "")).rejects.toThrow();
  await expect(
    store.searchStoredMessages(accountId, chatMid, "(?=unsafe)", true),
  ).rejects.toThrow();
});
