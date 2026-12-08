// フォローアップ #497: 空リアクション集合の明示とマージガードの回帰テスト。
// 履歴の変換（mapDecodedRawToMessage）が空のリアクションをキーごと落とすと、
// #497 のマージガードが「未提供」と判断して古いリアクションを残し続ける。
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mapDecodedRawToMessage } from "./messages.js";
import {
  getStoredMessages,
  releaseAccountChatCache,
  upsertMessages,
} from "../../storage/chatStore.js";
import { closeSqlite } from "../../storage/sqlite.js";

const previousDataDir = process.env.VYLINE_DATA_DIR;
let dataDir: string;

beforeAll(async () => {
  // 他のテストファイルの fire-and-forget 経路（logMessageAsync → getStoredChats）が
  // プロセス共有の SQLite 接続を別ディレクトリで初期化したままになることがあるため、
  // 自分の temp dir を使う前に明示的に閉じておく。closeSqlite は未初期化でも安全。
  closeSqlite();
  dataDir = await mkdtemp(join(tmpdir(), "vyline-reaction-followup-"));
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

const SELF = "u-self-00000000000000000000000000";
const CHAT = "c-reaction-followup";

function rawMessage(partial: Record<string, unknown> = {}) {
  return {
    id: "1000",
    from: "u-peer",
    to: CHAT,
    text: "hello",
    contentType: "NONE",
    createdTime: 1000,
    ...partial,
  };
}

async function readOne(accountId: string, chatMid: string) {
  const rows = await getStoredMessages(accountId, chatMid, 10);
  return rows[0];
}

describe("mapDecodedRawToMessage reactions", () => {
  test("raw の reactions: [] は reactions: [] として明示される", () => {
    const mapped = mapDecodedRawToMessage(rawMessage({ reactions: [] }), SELF);
    expect(Object.hasOwn(mapped, "reactions")).toBe(true);
    expect(mapped.reactions).toEqual([]);
  });

  test("raw に reactions キーが無い場合はキーを付けない（未提供のまま）", () => {
    const mapped = mapDecodedRawToMessage(rawMessage({}), SELF);
    expect(Object.hasOwn(mapped, "reactions")).toBe(false);
  });

  test("非空の reactions は従来どおり写像される", () => {
    const mapped = mapDecodedRawToMessage(
      rawMessage({
        reactions: [
          {
            fromUserMid: "u-a",
            reactionType: { predefinedReactionType: 2 },
            atMillis: 1234,
          },
        ],
      }),
      SELF,
    );
    expect(mapped.reactions).toEqual([{ fromMid: "u-a", atMillis: 1234, type: 2 }]);
  });
});

describe("explicit empty reactions clear stored reactions", () => {
  test("履歴の再取得で空集合が来たら保存済みリアクションが消える", async () => {
    const accountId = "reaction-followup-clear";
    const withReactions = {
      ...mapDecodedRawToMessage(
        rawMessage({
          reactions: [
            {
              fromUserMid: "u-a",
              reactionType: { predefinedReactionType: 2 },
              atMillis: 1001,
            },
          ],
        }),
        SELF,
      ),
      chatMid: CHAT,
      savedAt: new Date().toISOString(),
    };
    await upsertMessages(accountId, CHAT, [withReactions]);
    expect((await readOne(accountId, CHAT))?.reactions).toEqual([
      { fromMid: "u-a", atMillis: 1001, type: 2 },
    ]);

    // 全リアクション取り消し後の履歴再取得: raw は reactions: [] を返す
    const cleared = {
      ...mapDecodedRawToMessage(rawMessage({ reactions: [] }), SELF),
      chatMid: CHAT,
      savedAt: new Date().toISOString(),
    };
    await upsertMessages(accountId, CHAT, [cleared]);
    await releaseAccountChatCache(accountId);
    const row = await readOne(accountId, CHAT);
    expect(row?.reactions ?? []).toEqual([]);
  });

  test("reactions キー無しの再 upsert は既存リアクションを残す（#497 の方針維持）", async () => {
    const accountId = "reaction-followup-keep";
    const withReactions = {
      ...mapDecodedRawToMessage(
        rawMessage({
          reactions: [
            {
              fromUserMid: "u-a",
              reactionType: { predefinedReactionType: 2 },
              atMillis: 1001,
            },
          ],
        }),
        SELF,
      ),
      chatMid: CHAT,
      savedAt: new Date().toISOString(),
    };
    await upsertMessages(accountId, CHAT, [withReactions]);

    // raw に reactions フィールド自体が無い行の再 upsert（未提供）
    const bare = {
      ...mapDecodedRawToMessage(rawMessage({}), SELF),
      chatMid: CHAT,
      savedAt: new Date().toISOString(),
    };
    await upsertMessages(accountId, CHAT, [bare]);
    await releaseAccountChatCache(accountId);
    const row = await readOne(accountId, CHAT);
    expect(row?.reactions).toEqual([{ fromMid: "u-a", atMillis: 1001, type: 2 }]);
  });
});
