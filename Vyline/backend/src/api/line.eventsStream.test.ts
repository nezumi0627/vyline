import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";

let dataDir: string;
let router: typeof import("./line.js").lineRouter;
let buffer: typeof import("../line/talkEventBuffer.js");
const account = "events-stream-test";

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, marker: string) {
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + 5_000;
  while (!text.includes(marker)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${marker}; got: ${text}`);
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  return text;
}

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "vyline-events-stream-"));
  process.env.VYLINE_DATA_DIR = dataDir;
  process.env.VYLINE_STORAGE_DIR = join(dataDir, "storage");
  process.env.VYLINE_BACKUP_DIR = join(dataDir, "backups");
  process.env.VYLINE_CHATDB_SAVE_MS = "60000";
  buffer = await import("../line/talkEventBuffer.js");
  ({ lineRouter: router } = await import("./line.js"));
});

afterAll(async () => {
  buffer.clearTalkEvents(account);
  const db = await import("../storage/sqlite.js");
  db.closeSqlite();
  await rm(dataDir, { recursive: true, force: true });
});

test("events/stream pushes hello and per-event seq notifications over SSE", async () => {
  const res = await router.request(`/${account}/events/stream`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const reader = res.body!.getReader();

  const hello = await readUntil(reader, "event: hello");
  expect(hello).toContain('"seq":0');

  buffer.pushTalkEvent(account, { kind: "read", chatMid: "u-peer" });
  const frame = await readUntil(reader, "event: events");
  expect(frame).toContain('"seq":1');

  buffer.pushTalkEventAtSequence(account, { kind: "read", chatMid: "u-peer" }, 3);
  const second = await readUntil(reader, '"seq":3');
  expect(second).toContain("event: events");

  await reader.cancel();
});
