import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const testRoot = await mkdtemp(join(tmpdir(), "vyline-op-quarantine-"));
process.env.VYLINE_DATA_DIR = join(testRoot, "data");
// テストを速くするため閾値を 3 にする（import 前に設定する必要がある）
process.env.VYLINE_OPS_POISON_THRESHOLD = "3";

const { isOpQuarantined, noteOpFailure, noteOpSuccess, opKeyOf, OPS_POISON_THRESHOLD } =
  await import("./opQuarantine.js");
const { clearRegisteredAccountCaches } = await import("./cache.js");
const { accountDir, accountFile } = await import("../../storage/accountDirs.js");

afterAll(async () => {
  await rm(testRoot, { recursive: true, force: true });
});

const fail = (accountId: string, op: Parameters<typeof opKeyOf>[0]) =>
  noteOpFailure(accountId, opKeyOf(op), op, new Error("boom"));

describe("opQuarantine", () => {
  test("threshold env is applied and clamped to >= 1", () => {
    expect(OPS_POISON_THRESHOLD).toBe(3);
  });

  test("counts consecutive failures and quarantines at the threshold", async () => {
    const accountId = "oq-count";
    const op = { type: "RECEIVE_MESSAGE", revision: 11, message: { id: "m-1" } };

    const first = await fail(accountId, op);
    expect(first).toEqual({ attempts: 1, quarantined: false });
    expect(isOpQuarantined(accountId, opKeyOf(op))).toBe(false);

    const second = await fail(accountId, op);
    expect(second).toEqual({ attempts: 2, quarantined: false });

    const third = await fail(accountId, op);
    expect(third).toEqual({ attempts: 3, quarantined: true });
    expect(isOpQuarantined(accountId, opKeyOf(op))).toBe(true);

    // 退避後も失敗を記録し続けるが quarantined は変わらない
    const fourth = await fail(accountId, op);
    expect(fourth).toEqual({ attempts: 4, quarantined: true });
  });

  test("writes a durable JSONL record when quarantining", async () => {
    const accountId = "oq-record";
    const op = {
      type: "RECEIVE_MESSAGE",
      revision: 21,
      param1: "p1",
      message: { id: "m-poison", contentType: "NONE" },
    };
    for (let i = 0; i < 3; i++) await fail(accountId, op);

    const line = (await readFile(accountFile(accountId, "ops-quarantine.jsonl"), "utf8"))
      .split("\n")
      .filter(Boolean)
      .at(-1);
    const entry = JSON.parse(line ?? "{}");
    expect(entry.accountId).toBe(accountId);
    expect(entry.opKey).toBe(opKeyOf(op));
    expect(entry.opType).toBe("RECEIVE_MESSAGE");
    expect(entry.revision).toBe("21");
    expect(entry.param1).toBe("p1");
    expect(entry.messageId).toBe("m-poison");
    expect(entry.contentType).toBe("NONE");
    expect(entry.attempts).toBe(3);
    expect(entry.error.message).toBe("boom");
    expect(typeof entry.at).toBe("string");

    // 記録は quarantine 時の 1 回だけ（重複追記しない）
    await fail(accountId, op);
    const lines = (await readFile(accountFile(accountId, "ops-quarantine.jsonl"), "utf8"))
      .split("\n")
      .filter(Boolean);
    expect(lines.length).toBe(1);
  });

  test("does not quarantine when the record write fails", async () => {
    const accountId = "oq-writefail";
    const op = { type: "RECEIVE_MESSAGE", revision: 71, message: { id: "m-wf" } };
    // ops-quarantine.jsonl のパスをディレクトリにして追記を失敗させる
    await mkdir(accountDir(accountId), { recursive: true });
    await mkdir(accountFile(accountId, "ops-quarantine.jsonl"), { recursive: true });

    // 閾値に達しても、記録できなければ退避されない（op を失わないため）
    for (let i = 0; i < 3; i++) {
      expect((await fail(accountId, op)).quarantined).toBe(false);
    }
    expect(isOpQuarantined(accountId, opKeyOf(op))).toBe(false);

    // 書き込めるようになれば、次の失敗で記録つきで退避される
    await rm(accountFile(accountId, "ops-quarantine.jsonl"), { recursive: true, force: true });
    expect((await fail(accountId, op)).quarantined).toBe(true);
    expect(isOpQuarantined(accountId, opKeyOf(op))).toBe(true);
  });

  test("success resets the consecutive-failure counter", async () => {
    const accountId = "oq-reset";
    const op = { type: "NOTIFIED_READ_MESSAGE", revision: 31, param1: "c-chat" };

    await fail(accountId, op);
    await fail(accountId, op);
    noteOpSuccess(accountId, opKeyOf(op));

    // カウンタがリセットされていれば 2 回の失敗では退避されない
    expect((await fail(accountId, op)).quarantined).toBe(false);
    expect((await fail(accountId, op)).quarantined).toBe(false);
    expect((await fail(accountId, op)).quarantined).toBe(true);
  });

  test("tracks operations independently by key", async () => {
    const accountId = "oq-keys";
    const opA = { type: "RECEIVE_MESSAGE", revision: 41, message: { id: "m-a" } };
    const opB = { type: "RECEIVE_MESSAGE", revision: 42, message: { id: "m-b" } };

    await fail(accountId, opA);
    await fail(accountId, opA);
    expect((await fail(accountId, opB)).attempts).toBe(1);
    expect(isOpQuarantined(accountId, opKeyOf(opB))).toBe(false);
    expect((await fail(accountId, opA)).quarantined).toBe(true);
    expect(isOpQuarantined(accountId, opKeyOf(opA))).toBe(true);
    expect(isOpQuarantined(accountId, opKeyOf(opB))).toBe(false);
  });

  test("logout cache sweep clears failure counts and quarantine state", async () => {
    const accountId = "oq-clear";
    const op = { type: "NOTIFIED_UPDATE_CHAT", revision: 51, param1: "c-chat" };
    for (let i = 0; i < 3; i++) await fail(accountId, op);
    expect(isOpQuarantined(accountId, opKeyOf(op))).toBe(true);

    clearRegisteredAccountCaches(accountId);
    expect(isOpQuarantined(accountId, opKeyOf(op))).toBe(false);
    expect((await fail(accountId, op)).attempts).toBe(1);

    // 他アカウントの状態はクリアされない
    const other = { type: "NOTIFIED_UPDATE_CHAT", revision: 52, param1: "c-chat" };
    for (let i = 0; i < 3; i++) await fail("oq-clear-other", other);
    clearRegisteredAccountCaches(accountId);
    expect(isOpQuarantined("oq-clear-other", opKeyOf(other))).toBe(true);
  });

  test("opKeyOf is stable across refetches and distinguishes distinct ops", () => {
    const base = {
      type: "RECEIVE_MESSAGE",
      revision: 61,
      param1: "a",
      param2: "b",
      param3: "c",
      message: { id: "m-x", text: "secret body" },
    };
    // 本文が変わっても同じ op は同じキー（id ベース）
    const refetched = { ...base, message: { id: "m-x", text: "different body" } };
    expect(opKeyOf(base)).toBe(opKeyOf(refetched));

    expect(opKeyOf({ ...base, revision: 62 })).not.toBe(opKeyOf(base));
    expect(opKeyOf({ ...base, type: "NOTIFIED_RECEIVE_MESSAGE" })).not.toBe(opKeyOf(base));
    expect(opKeyOf({ ...base, param1: "z" })).not.toBe(opKeyOf(base));
    expect(opKeyOf({ ...base, message: { id: "m-y" } })).not.toBe(opKeyOf(base));
    // revision が欠ける op 同士も params / message id で区別できる
    const noRevA = { type: "7", param1: "m-1", param2: "c-1" };
    const noRevB = { type: "7", param1: "m-2", param2: "c-1" };
    expect(opKeyOf(noRevA)).not.toBe(opKeyOf(noRevB));
  });
});
