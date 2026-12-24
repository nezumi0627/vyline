import { expect, test } from "bun:test";
import { contentTypeLabel } from "./format.js";

test("contentTypeLabel returns the same label for LINE numeric and named types", () => {
  expect(contentTypeLabel("1")).toBe(contentTypeLabel("IMAGE"));
  expect(contentTypeLabel("16")).toBe(contentTypeLabel("POSTNOTIFICATION"));
  expect(contentTypeLabel("UNSEND")).toBe(contentTypeLabel("UNSENT"));
});

test("contentTypeLabel keeps established visible labels", () => {
  expect(contentTypeLabel("NONE")).toBe("(空メッセージ)");
  expect(contentTypeLabel("E2EE_UNAVAILABLE")).toBe("メッセージを表示できません");
  expect(contentTypeLabel("UNKNOWN")).toBe("(UNKNOWN)");
});
