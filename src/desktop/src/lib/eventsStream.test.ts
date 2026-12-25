import { expect, test } from "bun:test";
import { createEventsStream, eventsPollIntervalMs, eventsStreamUrl } from "./eventsStream.js";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static reset() {
    FakeEventSource.instances = [];
  }
  url: string;
  readyState = 1;
  closed = false;
  listeners = new Map<string, Array<(ev: { data?: unknown }) => void>>();
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  close() {
    this.closed = true;
  }
  addEventListener(type: string, listener: (ev: { data?: unknown }) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  emit(type: string, data?: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data });
  }
}

function setup(overrides: Partial<Parameters<typeof createEventsStream>[0]> = {}) {
  FakeEventSource.reset();
  let cursor = 0;
  const syncs: number[] = [];
  const controller = createEventsStream({
    accountId: "acct",
    getCursor: () => cursor,
    triggerSync: () => {
      syncs.push(Date.now());
    },
    eventSourceImpl: FakeEventSource as never,
    reconnectBaseDelayMs: 1,
    heartbeatTimeoutMs: 20,
    ...overrides,
  });
  const es = () => FakeEventSource.instances[FakeEventSource.instances.length - 1]!;
  return {
    controller,
    es,
    syncs,
    setCursor: (next: number) => {
      cursor = next;
    },
  };
}

test("eventsPollIntervalMs keeps the aggressive cadence while push is down", () => {
  expect(eventsPollIntervalMs("visible", true, false)).toBe(2_000);
  expect(eventsPollIntervalMs("visible", false, false)).toBe(8_000);
  expect(eventsPollIntervalMs("hidden", true, false)).toBe(60_000);
});

test("eventsPollIntervalMs relaxes to a safety net while push is live", () => {
  expect(eventsPollIntervalMs("visible", true, true)).toBe(300_000);
  expect(eventsPollIntervalMs("visible", false, true)).toBe(300_000);
  expect(eventsPollIntervalMs("hidden", true, true)).toBe(60_000);
});

test("eventsStreamUrl targets the account stream endpoint", () => {
  expect(eventsStreamUrl("u abc")).toBe(`/api/line/${encodeURIComponent("u abc")}/events/stream`);
});

test("syncs once on open and again on new event sequences", async () => {
  const { controller, es, syncs, setCursor } = setup();
  es().emit("open");
  await Promise.resolve();
  expect(syncs.length).toBe(1);
  expect(controller.isLive()).toBe(true);

  setCursor(4);
  es().emit("events", JSON.stringify({ seq: 5 }));
  await Promise.resolve();
  expect(syncs.length).toBe(2);

  // カーソル一致 = drain 済みなので同期しない
  setCursor(5);
  es().emit("heartbeat", JSON.stringify({ seq: 5 }));
  await Promise.resolve();
  expect(syncs.length).toBe(2);

  controller.close();
});

test("coalesces notifications during an inflight sync into one follow-up", async () => {
  FakeEventSource.reset();
  let resolveSync: (() => void) | null = null;
  let calls = 0;
  const controller = createEventsStream({
    accountId: "acct",
    getCursor: () => 0,
    triggerSync: () => {
      calls += 1;
      return new Promise<void>((resolve) => {
        resolveSync = resolve;
      });
    },
    eventSourceImpl: FakeEventSource as never,
    reconnectBaseDelayMs: 1,
    heartbeatTimeoutMs: 20,
  });
  const es = FakeEventSource.instances[0]!;
  es.emit("open");
  await Promise.resolve();
  expect(calls).toBe(1);

  es.emit("events", JSON.stringify({ seq: 1 }));
  es.emit("events", JSON.stringify({ seq: 2 }));
  resolveSync!();
  await new Promise((resolve) => setTimeout(resolve, 0));
  // inflight 中の 2 通知は 1 回の追加分にまとまる
  expect(calls).toBe(2);

  resolveSync!();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(calls).toBe(2);
  controller.close();
});

test("reconnects with backoff when the server closes the stream permanently", async () => {
  const { controller, es } = setup();
  es().emit("open");
  await Promise.resolve();
  expect(FakeEventSource.instances.length).toBe(1);

  es().readyState = 2; // CLOSED — HTTP エラー応答では自動再接続されない
  es().emit("error");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(FakeEventSource.instances.length).toBe(2);
  expect(controller.isLive()).toBe(false);

  controller.close();
});

test("reports liveness transitions so the poll cadence can switch immediately", async () => {
  FakeEventSource.reset();
  const transitions: boolean[] = [];
  const controller = createEventsStream({
    accountId: "acct",
    getCursor: () => 0,
    triggerSync: () => {},
    eventSourceImpl: FakeEventSource as never,
    reconnectBaseDelayMs: 1,
    heartbeatTimeoutMs: 20,
    onLivenessChange: (live) => transitions.push(live),
  });
  const es = FakeEventSource.instances[0]!;
  es.emit("open");
  es.readyState = 2;
  es.emit("error");
  es.emit("error"); // 重複 transition は通知しない
  expect(transitions).toEqual([true, false]);
  controller.close();
  expect(transitions).toEqual([true, false]); // close は既に false なので通知なし
});

test("closes the socket and stops reconnecting on close()", async () => {
  const { controller, es } = setup();
  es().emit("open");
  controller.close();
  expect(es().closed).toBe(true);

  es().readyState = 2;
  es().emit("error");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(FakeEventSource.instances.length).toBe(1);
});
