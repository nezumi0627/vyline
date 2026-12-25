import { afterEach, expect, test } from "bun:test";
import {
  clearTalkEvents,
  drainTalkEvents,
  pushTalkEvent,
  pushTalkEventAtSequence,
  restoreTalkEventBuffer,
  subscribeTalkEventSeqs,
  talkEventBufferSeq,
} from "./talkEventBuffer.js";

afterEach(() => clearTalkEvents("offline-outbox-restore"));
afterEach(() => clearTalkEvents("push-fanout"));

test("restores persisted event sequence and resumes polling after restart", () => {
  restoreTalkEventBuffer(
    "offline-outbox-restore",
    [
      { kind: "read", chatMid: "u-peer", seq: 8 },
      { kind: "revoke", chatMid: "u-peer", messageId: "9", seq: 9 },
    ],
    9,
  );

  expect(drainTalkEvents("offline-outbox-restore", 8)).toEqual({
    cursor: 9,
    events: [{ kind: "revoke", chatMid: "u-peer", messageId: "9", seq: 9 }],
    reset: false,
    seq: 9,
  });
});

test("detects a client cursor older than the retained event window", () => {
  restoreTalkEventBuffer(
    "offline-outbox-restore",
    [{ kind: "read", chatMid: "u-peer", seq: 600 }],
    800,
  );

  expect(drainTalkEvents("offline-outbox-restore", 2)).toEqual({
    cursor: 800,
    events: [],
    reset: true,
    seq: 800,
  });
});

test("notifies subscribers on push and stops after unsubscribe", () => {
  const seen: number[] = [];
  const unsubscribe = subscribeTalkEventSeqs("push-fanout", (seq) => seen.push(seq));

  pushTalkEvent("push-fanout", { kind: "read", chatMid: "u-peer" });
  pushTalkEventAtSequence("push-fanout", { kind: "read", chatMid: "u-peer" }, 5);
  expect(seen).toEqual([1, 5]);
  expect(talkEventBufferSeq("push-fanout")).toBe(5);

  unsubscribe();
  pushTalkEvent("push-fanout", { kind: "read", chatMid: "u-peer" });
  expect(seen).toEqual([1, 5]);
});

test("does not notify for a duplicate sequence or another account", () => {
  const seen: number[] = [];
  subscribeTalkEventSeqs("push-fanout", (seq) => seen.push(seq));

  pushTalkEventAtSequence("push-fanout", { kind: "read", chatMid: "u-peer" }, 3);
  pushTalkEventAtSequence("push-fanout", { kind: "read", chatMid: "u-peer" }, 3);
  pushTalkEvent("other-account", { kind: "read", chatMid: "u-peer" });
  expect(seen).toEqual([3]);
});

test("a failing subscriber does not block the others", () => {
  const seen: number[] = [];
  subscribeTalkEventSeqs("push-fanout", () => {
    throw new Error("boom");
  });
  subscribeTalkEventSeqs("push-fanout", (seq) => seen.push(seq));

  pushTalkEvent("push-fanout", { kind: "read", chatMid: "u-peer" });
  expect(seen).toEqual([1]);
});
