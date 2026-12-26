import { expect, test } from "bun:test";
import { isSubdeviceAuthRequest, scopedAccount } from "./requestScope";

test("subdevice auth requests cover the subdevices tree", () => {
  expect(isSubdeviceAuthRequest("/api/auth/subdevices", "GET")).toBe(true);
  expect(isSubdeviceAuthRequest("/auth/subdevices/pairing/abc", "POST")).toBe(true);
  expect(isSubdeviceAuthRequest("/api/auth/subdevices/heartbeat", "POST")).toBe(true);
});

test("paired subdevices may read the account/session lists for first paint (#432)", () => {
  expect(isSubdeviceAuthRequest("/api/auth/accounts", "GET")).toBe(true);
  expect(isSubdeviceAuthRequest("/auth/sessions", "GET")).toBe(true);
  expect(isSubdeviceAuthRequest("/api/auth/accounts", "POST")).toBe(false);
  expect(isSubdeviceAuthRequest("/api/auth/accounts/extra", "GET")).toBe(false);
});

test("other paths are not subdevice auth requests", () => {
  expect(isSubdeviceAuthRequest("/api/line/acc/chats", "GET")).toBe(false);
  expect(isSubdeviceAuthRequest("/api/auth/login", "POST")).toBe(false);
});

test("scopedAccount extracts account ids from line and agent paths", () => {
  expect(scopedAccount("/api/line/acc1/chats")).toEqual({ kind: "accountId", value: "acc1" });
  expect(scopedAccount("/line/acc1")).toEqual({ kind: "accountId", value: "acc1" });
  expect(scopedAccount("/api/beta/agent-i/acc2/run")).toEqual({ kind: "accountId", value: "acc2" });
});

test("scopedAccount extracts mids from settings/handoff/diagnostics paths", () => {
  expect(scopedAccount("/api/settings/accounts/u123/profile")).toEqual({
    kind: "mid",
    value: "u123",
  });
  expect(scopedAccount("/api/settings/accounts/u123/preferences")).toEqual({
    kind: "mid",
    value: "u123",
  });
  expect(scopedAccount("/api/settings/accounts/u123/chat-image")).toEqual({
    kind: "mid",
    value: "u123",
  });
  expect(scopedAccount("/api/handoff/u123")).toEqual({ kind: "mid", value: "u123" });
  expect(scopedAccount("/api/diagnostics/u123/logs")).toEqual({ kind: "mid", value: "u123" });
});

test("scopedAccount returns null outside scoped routes and decodes values", () => {
  expect(scopedAccount("/api/auth/accounts")).toBeNull();
  expect(scopedAccount("/api/line/%E3%81%82/chats")).toEqual({ kind: "accountId", value: "あ" });
  expect(scopedAccount("/api/line/%E3%81/chats")).toEqual({ kind: "accountId", value: "" });
});
