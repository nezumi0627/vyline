/**
 * api/line/shared.test.ts (peer key) — PeerKeyChangedError の handleError  mapping。
 *
 * TOFU ピンと違う相手公開鍵で送信を止めたとき、BFF は 409 + code
 * E2EE_PEER_KEY_CHANGED + 新旧フィンガープリントを返す。
 * フロントはこれを受けて鍵変更ダイアログを出す。
 */

import { describe, expect, test } from "bun:test";
import { PeerKeyChangedError } from "@vyline-dev/protocol";
import { handleError } from "./shared.js";

function fakeContext() {
  let body: unknown;
  let status: number | undefined;
  const c = {
    json: (b: unknown, s?: number) => {
      body = b;
      status = s;
      return { body, status };
    },
  } as never;
  return { c, get: () => ({ body, status }) };
}

test("handleError — 不正な相手公開鍵は、平文の確認を出さない 409 にする", () => {
  const { c, get } = fakeContext();
  handleError(Object.assign(new Error("x"), { code: "E2EE_PEER_KEY_INVALID" }), c);
  expect(get()).toEqual({
    status: 409,
    body: {
      ok: false,
      error: "相手の暗号化鍵が不正なため、送信しませんでした。",
      code: "E2EE_PEER_KEY_INVALID",
    },
  });
});

test("handleError — 送信制限は restricted として返す", () => {
  for (const code of ["ABUSE_BLOCK", "EXCESSIVE_ACCESS"]) {
    const { c, get } = fakeContext();
    handleError(new Error(`Request internal failed, sendMessage(/S4): ${code}`), c);
    expect(get()).toMatchObject({ status: 403, body: { deliveryStatus: "restricted" } });
  }
});

describe("handleError — PeerKeyChangedError", () => {
  test("409 + E2EE_PEER_KEY_CHANGED + 新旧フィンガープリントを返す", () => {
    const err = new PeerKeyChangedError({
      mid: "u-peer00000000000000000000000000001",
      oldKeyId: 7,
      oldFingerprint: "aa".repeat(32),
      newKeyId: 8,
      newFingerprint: "bb".repeat(32),
    });
    const { c, get } = fakeContext();
    handleError(err, c);
    const { body, status } = get() as {
      body: {
        ok: boolean;
        error: string;
        code: string;
        peerKeyChange: {
          mid: string;
          oldKeyId: number;
          newKeyId: number;
          oldFingerprint: string;
          newFingerprint: string;
        };
      };
      status: number;
    };
    expect(status).toBe(409);
    expect(body.ok).toBe(false);
    expect(body.code).toBe("E2EE_PEER_KEY_CHANGED");
    expect(body.peerKeyChange.mid).toBe("u-peer00000000000000000000000000001");
    expect(body.peerKeyChange.oldKeyId).toBe(7);
    expect(body.peerKeyChange.newKeyId).toBe(8);
    expect(body.peerKeyChange.oldFingerprint).toBe("aa".repeat(32));
    expect(body.peerKeyChange.newFingerprint).toBe("bb".repeat(32));
    // エラー文言に鍵素材が含まれない
    expect(body.error).not.toContain("aa".repeat(32));
  });
});
