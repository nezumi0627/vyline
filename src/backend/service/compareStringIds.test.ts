import { expect, test } from "bun:test";
import { compareStringIds } from "./compareStringIds.js";

test("compares numeric ids numerically, not lexicographically", () => {
  expect(compareStringIds("2", "10")).toBe(-1);
  expect(compareStringIds("10", "2")).toBe(1);
  expect(compareStringIds("10", "10")).toBe(0);
});

test("falls back to localeCompare for non-numeric ids", () => {
  expect(compareStringIds("a", "b")).toBe(-1);
  expect(compareStringIds("b", "a")).toBe(1);
  expect(compareStringIds("a", "a")).toBe(0);
});
