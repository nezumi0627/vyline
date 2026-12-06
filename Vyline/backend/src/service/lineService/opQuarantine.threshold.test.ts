import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const testRoot = await mkdtemp(join(tmpdir(), "vyline-op-quarantine-threshold-"));
// 環境変数は同じプロセスの他テストへ漏らさないよう、元の値に戻す
const prevDataDir = process.env.VYLINE_DATA_DIR;
const prevThreshold = process.env.VYLINE_OPS_POISON_THRESHOLD;
process.env.VYLINE_DATA_DIR = join(testRoot, "data");
process.env.VYLINE_OPS_POISON_THRESHOLD = "3";

const { parseOpsPoisonThreshold } = await import("./opQuarantine.js");

afterAll(async () => {
  // biome-ignore lint/performance/noDelete: undefined 代入は文字列化されるため、未設定だった変数は delete で除去する
  if (prevDataDir === undefined) delete process.env.VYLINE_DATA_DIR;
  else process.env.VYLINE_DATA_DIR = prevDataDir;
  // biome-ignore lint/performance/noDelete: 同上
  if (prevThreshold === undefined) delete process.env.VYLINE_OPS_POISON_THRESHOLD;
  else process.env.VYLINE_OPS_POISON_THRESHOLD = prevThreshold;
  await rm(testRoot, { recursive: true, force: true });
});

describe("parseOpsPoisonThreshold", () => {
  test("parses env override values defensively", async () => {
    // 非数値・NaN は既定の 5 へフォールバック（NaN だと attempts < threshold が
    // 常に false になり、初回失敗で即退避される）
    expect(parseOpsPoisonThreshold("not-a-number")).toBe(5);
    expect(parseOpsPoisonThreshold(undefined)).toBe(5);
    expect(parseOpsPoisonThreshold("")).toBe(5);
    expect(parseOpsPoisonThreshold("3")).toBe(3);
    // 小数は切り捨て、1 未満は 1 へクランプ
    expect(parseOpsPoisonThreshold("2.7")).toBe(2);
    expect(parseOpsPoisonThreshold("0")).toBe(1);
    expect(parseOpsPoisonThreshold("-4")).toBe(1);
  });
});
