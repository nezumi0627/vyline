/**
 * line/e2eeKeyEvents.test.ts — #541 自己鍵イベントの中継。
 *
 * protocol の BaseClient が emit する `e2ee:keyMismatch` /
 * `e2ee:keyUnverified` を backend が受け、既存の Talk Push バッファへ
 * 載せること（新規の配送基盤を作らない）と、記録・重複抑止・不正
 * ペイロードの扱いを固定する。UI 側の表示は desktop 側のテストで扱う。
 */

import { describe, expect, test } from "bun:test";
import {
  attachE2EEKeyEventListeners,
  clearE2EEKeyEvents,
  getE2EEKeyEvents,
  recordE2EEKeyEvent,
  type E2EEKeyEventEmitter,
  type E2EEKeyEventKind,
} from "./e2eeKeyEvents.js";
import { drainTalkEvents } from "./talkEventBuffer.js";

function makeEmitter(): {
  emitter: E2EEKeyEventEmitter;
  fire: (kind: E2EEKeyEventKind, payload: unknown) => void;
  listenerCount: (kind: E2EEKeyEventKind) => number;
} {
  const listeners = new Map<string, Array<(payload: unknown) => void>>();
  const emitter: E2EEKeyEventEmitter = {
    on: (event, listener) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    },
  };
  return {
    emitter,
    fire: (kind, payload) => {
      for (const listener of listeners.get(kind) ?? []) listener(payload);
    },
    listenerCount: (kind) => listeners.get(kind)?.length ?? 0,
  };
}

describe("recordE2EEKeyEvent", () => {
  test("keyMismatch を記録し Talk Push バッファへ載せる", () => {
    const accountId = "e2ee-key-events-mismatch";
    const record = recordE2EEKeyEvent(accountId, "e2ee:keyMismatch", {
      keyId: 7,
      reason: "privKey does not match server-registered pubKey",
    });
    expect(record?.kind).toBe("e2ee:keyMismatch");
    expect(record?.keyId).toBe(7);
    expect(record?.reason).toBe("privKey does not match server-registered pubKey");
    expect(typeof record?.at).toBe("number");

    const { events } = drainTalkEvents(accountId, 0);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "e2ee:keyMismatch",
      keyId: 7,
      reason: "privKey does not match server-registered pubKey",
    });
    expect(getE2EEKeyEvents(accountId).mismatch?.keyId).toBe(7);
    clearE2EEKeyEvents(accountId);
  });

  test("keyUnverified を記録し Talk Push バッファへ載せる（送信は止めない — 表示のみ）", () => {
    const accountId = "e2ee-key-events-unverified";
    const record = recordE2EEKeyEvent(accountId, "e2ee:keyUnverified", {
      keyId: 8,
      reason: "server verification unavailable; deferred to post-login check",
    });
    expect(record?.kind).toBe("e2ee:keyUnverified");
    const { events } = drainTalkEvents(accountId, 0);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "e2ee:keyUnverified", keyId: 8 });
    expect(getE2EEKeyEvents(accountId).unverified?.keyId).toBe(8);
    clearE2EEKeyEvents(accountId);
  });

  test("keyId が無いペイロードは無視する（バッファへ載せない）", () => {
    const accountId = "e2ee-key-events-invalid";
    expect(recordE2EEKeyEvent(accountId, "e2ee:keyMismatch", { reason: "no keyId" })).toBeNull();
    expect(recordE2EEKeyEvent(accountId, "e2ee:keyMismatch", null)).toBeNull();
    expect(recordE2EEKeyEvent(accountId, "e2ee:keyMismatch", "junk")).toBeNull();
    expect(drainTalkEvents(accountId, 0).events).toHaveLength(0);
    expect(getE2EEKeyEvents(accountId)).toEqual({ mismatch: null, unverified: null });
  });

  test("同じ keyId の mismatch 確定で unverified 記録は落とす", () => {
    const accountId = "e2ee-key-events-supersede";
    recordE2EEKeyEvent(accountId, "e2ee:keyUnverified", { keyId: 9, reason: "deferred" });
    expect(getE2EEKeyEvents(accountId).unverified?.keyId).toBe(9);
    recordE2EEKeyEvent(accountId, "e2ee:keyMismatch", { keyId: 9, reason: "mismatch" });
    expect(getE2EEKeyEvents(accountId).mismatch?.keyId).toBe(9);
    expect(getE2EEKeyEvents(accountId).unverified).toBeNull();
    clearE2EEKeyEvents(accountId);
  });
});

describe("attachE2EEKeyEventListeners", () => {
  test("emit → 記録 → バッファの全経路がつながる", () => {
    const accountId = "e2ee-key-events-attach";
    const { emitter, fire } = makeEmitter();
    attachE2EEKeyEventListeners(emitter, accountId);
    fire("e2ee:keyMismatch", { keyId: 7, reason: "mismatch" });
    fire("e2ee:keyUnverified", { keyId: 8, reason: "deferred" });
    const { events } = drainTalkEvents(accountId, 0);
    expect(events.map((e) => e.kind)).toEqual(["e2ee:keyMismatch", "e2ee:keyUnverified"]);
    expect(getE2EEKeyEvents(accountId).mismatch?.keyId).toBe(7);
    expect(getE2EEKeyEvents(accountId).unverified?.keyId).toBe(8);
    clearE2EEKeyEvents(accountId);
  });

  test("同一 emitter への二重登録は 1 回分だけ push する", () => {
    const accountId = "e2ee-key-events-double-attach";
    const { emitter, fire, listenerCount } = makeEmitter();
    attachE2EEKeyEventListeners(emitter, accountId);
    attachE2EEKeyEventListeners(emitter, accountId);
    expect(listenerCount("e2ee:keyMismatch")).toBe(1);
    expect(listenerCount("e2ee:keyUnverified")).toBe(1);
    fire("e2ee:keyMismatch", { keyId: 7, reason: "mismatch" });
    expect(drainTalkEvents(accountId, 0).events).toHaveLength(1);
    clearE2EEKeyEvents(accountId);
  });
});
