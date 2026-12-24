// comparableStoredMessage: JSON round-trip と等価な正規化の単体検証。
// JSON 方式（JSON.parse(JSON.stringify(x))）と比較し、undefined 値のキー除去・
// 配列内 undefined→null・Date→ISO・NaN/±Infinity→null・-0→0 が一致することと、
// chatMid が "" に揃えられることを確認する。
import { describe, expect, test } from "bun:test";
import { isDeepStrictEqual } from "node:util";
import { comparableStoredMessage } from "./chatStore.js";
import type { StoredMessage } from "./chatStoreTypes.js";

function jsonComparable(message: StoredMessage): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(message)) as Record<string, unknown>;
  clone.chatMid = "";
  return clone;
}

function base(partial: Partial<StoredMessage> = {}): StoredMessage {
  return {
    id: "1000",
    chatMid: "c-test",
    from: "u-peer",
    to: "c-test",
    text: "hello",
    contentType: "NONE",
    createdTime: 1000,
    isMyMessage: false,
    savedAt: new Date(1000).toISOString(),
    ...partial,
  };
}

describe("comparableStoredMessage", () => {
  test("matches JSON round-trip on a rich message", () => {
    const message = base({
      contentMetadata: { MENTION: '{"MENTIONEES":[]}', REPLY: "1" },
      readBy: ["u-a", "u-b"],
      reactions: [{ fromMid: "u-a", atMillis: 1001, type: 1 }],
      history: [{ state: "edited", text: "before", contentType: "NONE", updatedTime: 999 }],
    });
    expect(isDeepStrictEqual(comparableStoredMessage(message), jsonComparable(message))).toBe(true);
  });

  test("drops undefined-valued keys at every depth like JSON does", () => {
    const message = base();
    // exactOptionalPropertyTypes のため実行時の undefined キーは直接代入する。
    (message as unknown as Record<string, unknown>).stickerAnimated = undefined;
    (message as unknown as Record<string, unknown>).contentMetadata = { A: undefined, B: "x" };
    const got = comparableStoredMessage(message);
    expect(isDeepStrictEqual(got, jsonComparable(message))).toBe(true);
    expect("stickerAnimated" in got).toBe(false);
    expect((got.contentMetadata as Record<string, unknown>).A).toBeUndefined();
    expect("A" in (got.contentMetadata as Record<string, unknown>)).toBe(false);
  });

  test("converts undefined array entries to null like JSON does", () => {
    const message = base({
      readBy: ["u-a", undefined, "u-b"] as unknown as string[],
    });
    expect(isDeepStrictEqual(comparableStoredMessage(message), jsonComparable(message))).toBe(true);
  });

  test("normalizes chatMid to empty string", () => {
    expect(comparableStoredMessage(base()).chatMid).toBe("");
    expect(comparableStoredMessage(base({ chatMid: "" })).chatMid).toBe("");
  });

  test("does not mutate the input message", () => {
    const message = base({ contentMetadata: { A: "x" } });
    const before = JSON.stringify(message);
    comparableStoredMessage(message);
    expect(JSON.stringify(message)).toBe(before);
  });
});
