import { afterEach, expect, test } from "bun:test";
import { LineObs } from "./mod.ts";

// LineObs の OBS prefix は環境変数 VYLINE_OBS_PREFIX で差し替え可能。
// 平文 http への差し替えは fail-closed で拒否されること。
const PREV = process.env.VYLINE_OBS_PREFIX;

afterEach(() => {
  // biome-ignore lint/performance/noDelete: assigning undefined leaves a literal "undefined" env value.
  if (PREV === undefined) delete process.env.VYLINE_OBS_PREFIX;
  else process.env.VYLINE_OBS_PREFIX = PREV;
});

test("LineObs refuses a non-https OBS prefix at construction", () => {
  process.env.VYLINE_OBS_PREFIX = "http://obs.example/";
  expect(() => new LineObs({} as never)).toThrow(/must use https/);
});

test("LineObs accepts the default https OBS prefix", () => {
  // biome-ignore lint/performance/noDelete: this test needs the variable to be absent, not stringified.
  delete process.env.VYLINE_OBS_PREFIX;
  const obs = new LineObs({} as never);
  expect(obs.prefix).toBe("https://obs-jp.line-apps.com/");
});
