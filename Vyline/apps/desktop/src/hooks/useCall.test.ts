import { describe, expect, test } from "bun:test";
import { isPlayablePcm } from "./useCall";

describe("isPlayablePcm", () => {
  test("accepts full and partial even-length frames", () => {
    expect(isPlayablePcm(480)).toBe(true);
    expect(isPlayablePcm(1920)).toBe(true);
    expect(isPlayablePcm(482)).toBe(true);
  });

  test("rejects frames too short to play", () => {
    expect(isPlayablePcm(0)).toBe(false);
    expect(isPlayablePcm(2)).toBe(false);
    expect(isPlayablePcm(478)).toBe(false);
  });

  test("rejects odd byte lengths that would throw RangeError in Int16Array (T3-05)", () => {
    expect(isPlayablePcm(481)).toBe(false);
    expect(isPlayablePcm(1921)).toBe(false);
    expect(() => new Int16Array(new ArrayBuffer(481))).toThrow(RangeError);
  });
});
