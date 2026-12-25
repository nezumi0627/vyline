import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = await mkdtemp(join(tmpdir(), "vyline-message-log-"));
process.env.VYLINE_DATA_DIR = dataDir;
process.env.VYLINE_LOG_DIR = join(dataDir, "logs");
const logs = await import("./messageLog.js");

test("flushes and releases an account message log stream", async () => {
  try {
    logs.appendMessageLog({
      ts: new Date().toISOString(),
      tsMillis: Date.now(),
      accountId: "account-a",
      kind: "message",
      direction: "in",
      chatMid: "chat-a",
      senderMid: "user-a",
      contentType: "text",
      text: "hello",
    });
    await Bun.sleep(25);
    await expect(logs.releaseAccountMessageLog("account-a")).resolves.toBeUndefined();
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("does not persist message text and creates the log file with mode 0600", async () => {
  const accountId = "account-no-plaintext";
  try {
    // streamFor はアカウントディレクトリを作らない（本番ではログイン時に作成済み）。
    await mkdir(join(dataDir, "accounts", accountId), { recursive: true });
    logs.appendMessageLog({
      ts: new Date().toISOString(),
      tsMillis: Date.now(),
      accountId,
      kind: "message",
      direction: "in",
      chatMid: "chat-a",
      senderMid: "user-a",
      contentType: "text",
      text: "secret-plaintext-fixture",
    });
    await Bun.sleep(25);
    await logs.releaseAccountMessageLog(accountId);
    const path = join(dataDir, "accounts", accountId, "message-log.jsonl");
    const raw = await readFile(path, "utf8");
    expect(raw).not.toContain("secret-plaintext-fixture");
    const parsedEntry = JSON.parse(raw.trim()) as Record<string, unknown>;
    expect(parsedEntry).not.toHaveProperty("text");
    // メタデータは残る。
    expect(parsedEntry).toMatchObject({
      accountId,
      chatMid: "chat-a",
      contentType: "text",
    });
    if (process.platform !== "win32") {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
  } finally {
    await logs.releaseAccountMessageLog(accountId).catch(() => undefined);
    await rm(dataDir, { recursive: true, force: true });
  }
});
