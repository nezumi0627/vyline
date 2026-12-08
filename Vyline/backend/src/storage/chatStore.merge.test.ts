// 監査用の一時テスト（コミットしない）。チャット保存系のパターン網羅検証。
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deleteRevokedMessage,
  getStoredMessages,
  insertRestoredMessages,
  markMessageRevoked,
  releaseAccountChatCache,
  restoreDeletedMessage,
  restoreRevokedMessage,
  softDeleteMessage,
  upsertMessages,
} from "./chatStore.js";
import type { StoredMessage } from "./chatStoreTypes.js";
import { accountDir } from "./accountDirs.js";
import { closeSqlite } from "./sqlite.js";

const previousDataDir = process.env.VYLINE_DATA_DIR;
let dataDir: string;
const accounts: string[] = [];

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "vyline-audit-"));
  process.env.VYLINE_DATA_DIR = dataDir;
});

afterAll(async () => {
  closeSqlite();
  if (previousDataDir === undefined) {
    // biome-ignore lint/performance/noDelete: テスト後始末
    delete process.env.VYLINE_DATA_DIR;
  } else process.env.VYLINE_DATA_DIR = previousDataDir;
  await rm(dataDir, { recursive: true, force: true });
});

function acct(): string {
  const a = `audit-${crypto.randomUUID()}`;
  accounts.push(a);
  return a;
}

function base(partial: Partial<StoredMessage>): StoredMessage {
  return {
    id: "1000",
    chatMid: "c-audit",
    from: "u-peer",
    to: "c-audit",
    text: "hello",
    contentType: "NONE",
    createdTime: 1000,
    isMyMessage: false,
    savedAt: new Date().toISOString(),
    ...partial,
  };
}

async function readOne(accountId: string, chatMid: string, includeDeleted = false) {
  const rows = await getStoredMessages(accountId, chatMid, 10, { includeDeleted });
  return rows[0];
}

describe("degradation by later incomplete upserts", () => {
  test("reactions survive a later upsert that omits the reactions key", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    const withReactions = base({
      reactions: [{ fromMid: "u-peer", atMillis: 1001, type: 2 }],
    });
    await upsertMessages(accountId, chatMid, [withReactions]);
    // マッパーはリアクションが無い行に reactions キーを付けない。その行の再 upsert。
    const { reactions: _dropped, ...bare } = base({});
    await upsertMessages(accountId, chatMid, [bare]);
    const row = await readOne(accountId, chatMid);
    expect(row?.reactions).toEqual([{ fromMid: "u-peer", atMillis: 1001, type: 2 }]);
  });

  test("reactions are replaced when a later upsert provides new reactions", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    await upsertMessages(accountId, chatMid, [
      base({ reactions: [{ fromMid: "u-a", atMillis: 1, type: 1 }] }),
    ]);
    await upsertMessages(accountId, chatMid, [
      base({
        reactions: [
          { fromMid: "u-a", atMillis: 1, type: 1 },
          { fromMid: "u-b", atMillis: 2, type: 3 },
        ],
      }),
    ]);
    const row = await readOne(accountId, chatMid);
    expect(row?.reactions?.length).toBe(2);
  });

  test("contentMetadata survives a later upsert with contentMetadata null (mapper shape)", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    await upsertMessages(accountId, chatMid, [
      base({
        contentType: "FLEX",
        text: null,
        contentMetadata: { FLEX_JSON: '{"type":"flex"}', ALT_TEXT: "flex alt" },
      }),
    ]);
    await upsertMessages(accountId, chatMid, [
      base({ contentType: "FLEX", text: null, contentMetadata: null }),
    ]);
    const row = await readOne(accountId, chatMid);
    expect(row?.contentMetadata).toEqual({ FLEX_JSON: '{"type":"flex"}', ALT_TEXT: "flex alt" });
  });

  test("relatedMessageId (reply target) survives a later upsert that omits it", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    await upsertMessages(accountId, chatMid, [base({ relatedMessageId: "999" })]);
    const { relatedMessageId: _dropped, ...bare } = base({});
    await upsertMessages(accountId, chatMid, [bare]);
    const row = await readOne(accountId, chatMid);
    expect(row?.relatedMessageId).toBe("999");
  });

  test("sticker flags survive a later upsert that omits them", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    await upsertMessages(accountId, chatMid, [
      base({
        contentType: "STICKER",
        text: null,
        contentMetadata: { STKID: "123", STKPKGID: "45", STKOPT: "A" },
        stickerAnimated: true,
      }),
    ]);
    const { stickerAnimated: _dropped, ...bare } = base({
      contentType: "STICKER",
      text: null,
      contentMetadata: null,
    });
    await upsertMessages(accountId, chatMid, [bare]);
    const row = await readOne(accountId, chatMid);
    expect(row?.stickerAnimated).toBe(true);
    expect(row?.contentMetadata?.STKID).toBe("123");
  });

  test("stored text survives a later bare UNSENT upsert (no snapshot path)", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    await upsertMessages(accountId, chatMid, [base({ text: "precious text" })]);
    await upsertMessages(accountId, chatMid, [base({ text: null, contentType: "UNSENT" })]);
    const row = await readOne(accountId, chatMid);
    expect(row?.text).toBe("precious text");
  });

  test("stored text/metadata survive a later NONE-type upsert with null text", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    await upsertMessages(accountId, chatMid, [
      base({
        contentType: "IMAGE",
        text: null,
        contentMetadata: { OID: "oid-1", DOWNLOAD_URL: "https://example.invalid/x" },
      }),
    ]);
    // text を持つ通常行 → NONE 化した行（E2EE_UNAVAILABLE ではない劣化）
    await upsertMessages(accountId, chatMid, [
      base({ contentType: "NONE", text: null, contentMetadata: null }),
    ]);
    const row = await readOne(accountId, chatMid);
    expect(row?.contentType).toBe("IMAGE");
    expect(row?.contentMetadata?.OID).toBe("oid-1");
  });

  test("E2EE_UNAVAILABLE upsert does not degrade stored text (PR #496 guard)", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    await upsertMessages(accountId, chatMid, [
      base({ text: "decrypted text", contentMetadata: { FOO: "bar" } }),
    ]);
    await upsertMessages(accountId, chatMid, [
      base({ text: null, contentType: "E2EE_UNAVAILABLE", contentMetadata: null }),
    ]);
    const row = await readOne(accountId, chatMid);
    expect(row?.text).toBe("decrypted text");
    expect(row?.contentMetadata).toEqual({ FOO: "bar" });
  });
});

describe("disk round-trip of rich content", () => {
  test("FLEX + reactions + reply survive release of the in-memory cache", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    const msg = base({
      contentType: "FLEX",
      text: null,
      contentMetadata: { FLEX_JSON: '{"type":"bubble"}', ALT_TEXT: "alt" },
      relatedMessageId: "555",
      reactions: [{ fromMid: "u-peer", atMillis: 42, type: 4 }],
    });
    await upsertMessages(accountId, chatMid, [msg]);
    await releaseAccountChatCache(accountId);
    const row = await readOne(accountId, chatMid);
    expect(row?.contentType).toBe("FLEX");
    expect(row?.contentMetadata).toEqual({ FLEX_JSON: '{"type":"bubble"}', ALT_TEXT: "alt" });
    expect(row?.relatedMessageId).toBe("555");
    expect(row?.reactions).toEqual([{ fromMid: "u-peer", atMillis: 42, type: 4 }]);
    await rm(accountDir(accountId), { recursive: true, force: true });
  });

  test("LOCATION metadata survives disk round-trip", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    await upsertMessages(accountId, chatMid, [
      base({
        contentType: "LOCATION",
        text: null,
        contentMetadata: { LATITUDE: "33.88", LONGITUDE: "130.87", ADDRESS: "Kitakyushu" },
      }),
    ]);
    await releaseAccountChatCache(accountId);
    const row = await readOne(accountId, chatMid);
    expect(row?.contentMetadata).toEqual({
      LATITUDE: "33.88",
      LONGITUDE: "130.87",
      ADDRESS: "Kitakyushu",
    });
    await rm(accountDir(accountId), { recursive: true, force: true });
  });
});

describe("deletion and restore patterns", () => {
  test("tombstone: hard-deleted revoked message cannot be resurrected by upsert or restore", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    const msg = base({ text: "to be revoked" });
    await upsertMessages(accountId, chatMid, [msg]);
    await markMessageRevoked(accountId, chatMid, msg.id);
    expect(await deleteRevokedMessage(accountId, chatMid, msg.id)).toBe("deleted");
    await upsertMessages(accountId, chatMid, [msg]);
    expect(await readOne(accountId, chatMid, true)).toBeUndefined();
    const restored = await insertRestoredMessages(accountId, chatMid, [msg]);
    expect(restored).toBe(0);
    expect(await readOne(accountId, chatMid, true)).toBeUndefined();
  });

  test("deleteRevokedMessage refuses a normal message", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    const msg = base({});
    await upsertMessages(accountId, chatMid, [msg]);
    expect(await deleteRevokedMessage(accountId, chatMid, msg.id)).toBe("not-revoked");
    expect(await readOne(accountId, chatMid)).toBeDefined();
  });

  test("revoke -> restoreRevokedMessage round trip restores text and type", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    const msg = base({ text: "revoke me", contentType: "NONE" });
    await upsertMessages(accountId, chatMid, [msg]);
    await markMessageRevoked(accountId, chatMid, msg.id);
    const revoked = await readOne(accountId, chatMid);
    expect(revoked?.text).toBeNull();
    expect(revoked?.contentType).toBe("UNSENT");
    const restored = await restoreRevokedMessage(accountId, chatMid, msg.id);
    expect(restored).toEqual({ text: "revoke me", contentType: "NONE" });
    const row = await readOne(accountId, chatMid);
    expect(row?.text).toBe("revoke me");
  });

  test("insertRestoredMessages inserts a fresh message", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    const n = await insertRestoredMessages(accountId, chatMid, [base({ text: "from desktop" })]);
    expect(n).toBe(1);
    expect((await readOne(accountId, chatMid))?.text).toBe("from desktop");
  });

  test("insertRestoredMessages repairs an E2EE_UNAVAILABLE row", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    await upsertMessages(accountId, chatMid, [
      base({ text: null, contentType: "E2EE_UNAVAILABLE" }),
    ]);
    const n = await insertRestoredMessages(accountId, chatMid, [
      base({ text: "repaired text", contentType: "NONE" }),
    ]);
    expect(n).toBe(1);
    const row = await readOne(accountId, chatMid);
    expect(row?.text).toBe("repaired text");
    expect(row?.contentType).toBe("NONE");
  });

  test("insertRestoredMessages does not degrade a complete row", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    await upsertMessages(accountId, chatMid, [base({ text: "complete text" })]);
    const n = await insertRestoredMessages(accountId, chatMid, [
      base({ text: "different text", contentType: "NONE" }),
    ]);
    expect(n).toBe(0);
    expect((await readOne(accountId, chatMid))?.text).toBe("complete text");
  });

  test("insertRestoredMessages repairs content of a soft-deleted row but keeps it deleted", async () => {
    const accountId = acct();
    const chatMid = "c-audit";
    const msg = base({ text: null, contentType: "E2EE_UNAVAILABLE" });
    await upsertMessages(accountId, chatMid, [msg]);
    expect(await softDeleteMessage(accountId, chatMid, msg.id)).toBe(true);
    await insertRestoredMessages(accountId, chatMid, [
      base({ text: "repaired while deleted", contentType: "NONE" }),
    ]);
    expect(await readOne(accountId, chatMid)).toBeUndefined();
    const deletedRow = await readOne(accountId, chatMid, true);
    expect(deletedRow?.text).toBe("repaired while deleted");
    // 注: getStoredMessages の返す Message 型には isDeleted が含まれない（変換で落とす）。
    // DB 上の is_deleted=1 維持は別途プローブで確認済み。
    expect(await restoreDeletedMessage(accountId, chatMid, msg.id)).toBe(true);
    expect((await readOne(accountId, chatMid))?.text).toBe("repaired while deleted");
  });
});
