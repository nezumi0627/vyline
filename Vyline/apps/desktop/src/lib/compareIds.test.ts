import { describe, expect, test } from "bun:test";
import { compareStringIds, compareStringIdsDescending } from "./compareIds";

describe("compareStringIds", () => {
  test("compares numeric IDs as numbers, not as strings", () => {
    expect(compareStringIds("2", "10")).toBe(-1);
    expect(compareStringIds("10", "2")).toBe(1);
    expect(compareStringIds("10", "10")).toBe(0);
    expect(compareStringIds("9007199254740993", "9007199254740992")).toBe(1);
  });

  test("falls back to localeCompare for non-numeric IDs", () => {
    expect(compareStringIds("a", "b")).toBe(-1);
    expect(compareStringIds("b", "a")).toBe(1);
    expect(compareStringIds("a", "a")).toBe(0);
    // 片方だけ数値化できない場合も localeCompare にフォールバックする
    expect(compareStringIds("10", "a")).toBeLessThan(0);
    expect(compareStringIds("a", "10")).toBeGreaterThan(0);
  });
});

describe("compareStringIdsDescending", () => {
  test("is the sign inversion of the ascending comparison", () => {
    expect(compareStringIdsDescending("2", "10")).toBe(1);
    expect(compareStringIdsDescending("10", "2")).toBe(-1);
    expect(compareStringIdsDescending("10", "10")).toBe(0);
    expect(compareStringIdsDescending("a", "b")).toBe(1);
    expect(compareStringIdsDescending("b", "a")).toBe(-1);
  });
});
