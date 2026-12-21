// #520 復号結果キャッシュの leaf モジュールの回帰テスト。
// M8 (TTL)、M9 (チャット単位の消去)、L9 (鍵識別子のキー含有) を固定する。
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import {
  DECRYPTED_MESSAGE_CACHE_TTL_MS,
  clearDecryptedMessageCache,
  decryptedMessageCacheKey,
  getDecryptedFields,
  setDecryptedFields,
} from "./decryptCache.js";
import { clearRegisteredAccountCaches } from "./cache.js";

afterEach(() => {
  setSystemTime();
});

function encrypted(id: string, cipher: string, partial: Record<string, unknown> = {}) {
  return {
    id,
    from: "u0000000000000000000000000000peer",
    to: "u00000000000000000000000000000self",
    text: null,
    contentType: 0,
    contentMetadata: { e2eeVersion: "2" },
    createdTime: 1_700_000_000_000,
    chunks: [
      new Uint8Array([1]),
      new TextEncoder().encode(cipher),
      new Uint8Array([2]),
      new Uint8Array([0, 0, 0, 7]),
      new Uint8Array([0, 0, 0, 9]),
    ],
    ...partial,
  };
}

describe("decryptCache — TTL (M8)", () => {
  test("復号結果は TTL(10 分)以内だけ有効で、期限切れは absent 扱い", () => {
    expect(DECRYPTED_MESSAGE_CACHE_TTL_MS).toBe(10 * 60_000);
    const accountId = "decrypt-cache-ttl";
    const chatMid = "u0000000000000000000000000000peer";
    const key = decryptedMessageCacheKey(accountId, chatMid, encrypted("1", "hello"));
    expect(key).not.toBeNull();
    const t0 = 1_800_000_000_000;
    setSystemTime(new Date(t0));
    setDecryptedFields(key as string, { text: "plain:hello", contentType: "NONE" });
    expect(getDecryptedFields(key as string)?.text).toBe("plain:hello");
    setSystemTime(new Date(t0 + DECRYPTED_MESSAGE_CACHE_TTL_MS - 1));
    expect(getDecryptedFields(key as string)?.text).toBe("plain:hello");
    setSystemTime(new Date(t0 + DECRYPTED_MESSAGE_CACHE_TTL_MS));
    expect(getDecryptedFields(key as string)).toBeUndefined();
  });
});

describe("decryptCache — チャット単位の消去 (M9)", () => {
  test("clearDecryptedMessageCache は指定チャットだけ消し、他チャットは残す", () => {
    const accountId = "decrypt-cache-clear-chat";
    const chatA = "c0000000000000000000000000000aaaa";
    const chatB = "c0000000000000000000000000000bbbb";
    const keyA = decryptedMessageCacheKey(accountId, chatA, encrypted("1", "hello")) as string;
    const keyB = decryptedMessageCacheKey(accountId, chatB, encrypted("1", "hello")) as string;
    setDecryptedFields(keyA, { text: "plain:hello", contentType: "NONE" });
    setDecryptedFields(keyB, { text: "plain:hello", contentType: "NONE" });
    expect(clearDecryptedMessageCache(accountId, chatA)).toBe(1);
    expect(getDecryptedFields(keyA)).toBeUndefined();
    expect(getDecryptedFields(keyB)?.text).toBe("plain:hello");
    expect(clearDecryptedMessageCache(accountId, chatA)).toBe(0);
    clearRegisteredAccountCaches(accountId);
    expect(getDecryptedFields(keyB)).toBeUndefined();
  });
});

describe("decryptCache — キャッシュキー (L9)", () => {
  test("送信者鍵 ID・グループ鍵 ID が変わるとキーが変わる", () => {
    const accountId = "decrypt-cache-keyid";
    const chatMid = "c0000000000000000000000000000group";
    const base = decryptedMessageCacheKey(accountId, chatMid, encrypted("1", "hello"));
    const senderChanged = decryptedMessageCacheKey(
      accountId,
      chatMid,
      encrypted("1", "hello", {
        chunks: [
          new Uint8Array([1]),
          new TextEncoder().encode("hello"),
          new Uint8Array([2]),
          new Uint8Array([0, 0, 0, 8]),
          new Uint8Array([0, 0, 0, 9]),
        ],
      }),
    );
    const groupChanged = decryptedMessageCacheKey(
      accountId,
      chatMid,
      encrypted("1", "hello", {
        chunks: [
          new Uint8Array([1]),
          new TextEncoder().encode("hello"),
          new Uint8Array([2]),
          new Uint8Array([0, 0, 0, 7]),
          new Uint8Array([0, 0, 0, 10]),
        ],
      }),
    );
    const same = decryptedMessageCacheKey(accountId, chatMid, encrypted("1", "hello"));
    expect(base).not.toBeNull();
    expect(senderChanged).not.toBe(base);
    expect(groupChanged).not.toBe(base);
    expect(same).toBe(base);
  });
});
