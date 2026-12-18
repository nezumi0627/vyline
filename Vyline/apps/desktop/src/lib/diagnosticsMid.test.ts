import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, mock, test } from "bun:test";

// useStore を差し替える: renderToStaticMarkup では zustand の selector が
// 初期状態しか見ないため、フックの解決ロジックを任意の store 状態で検証する。
// useEffect（プロフィール取得）は SSR では走らないので、同期解決の範囲をテストする。
type FakeStoreState = {
  self: { mid?: string };
  accountId: string | null;
  updateSelf: (patch: { mid: string }) => void;
};
let fakeStoreState: FakeStoreState = { self: {}, accountId: null, updateSelf: () => {} };

mock.module("./store.js", () => ({
  useStore: (selector: (state: FakeStoreState) => unknown) => selector(fakeStoreState),
}));

import { resolveDiagnosticsMid, useResolvedDiagnosticsMid } from "./diagnosticsMid";

describe("resolveDiagnosticsMid", () => {
  test("uses the profile MID, or the account ID when it is itself a MID", () => {
    expect(
      resolveDiagnosticsMid(
        "u11111111111111111111111111111111",
        "u22222222222222222222222222222222",
      ),
    ).toBe("u11111111111111111111111111111111");
    expect(resolveDiagnosticsMid(undefined, "u22222222222222222222222222222222")).toBe(
      "u22222222222222222222222222222222",
    );
  });

  test("rejects malformed identifiers", () => {
    expect(resolveDiagnosticsMid(undefined, "local-account-id")).toBeUndefined();
    expect(resolveDiagnosticsMid("bad-mid", "local-account-id")).toBeUndefined();
  });
});

describe("useResolvedDiagnosticsMid", () => {
  afterEach(() => {
    fakeStoreState = { self: {}, accountId: null, updateSelf: () => {} };
  });

  function Probe() {
    const mid = useResolvedDiagnosticsMid();
    return createElement("span", null, mid ?? "");
  }

  function renderProbe() {
    return renderToStaticMarkup(createElement(Probe));
  }

  test("returns the profile MID from the store", () => {
    fakeStoreState = {
      self: { mid: "u11111111111111111111111111111111" },
      accountId: "local-account-id",
      updateSelf: () => {},
    };
    expect(renderProbe()).toBe("<span>u11111111111111111111111111111111</span>");
  });

  test("falls back to the account ID when it is itself a MID", () => {
    fakeStoreState = {
      self: {},
      accountId: "u22222222222222222222222222222222",
      updateSelf: () => {},
    };
    expect(renderProbe()).toBe("<span>u22222222222222222222222222222222</span>");
  });

  test("returns undefined when neither the profile MID nor the account ID is a MID", () => {
    fakeStoreState = { self: {}, accountId: "local-account-id", updateSelf: () => {} };
    expect(renderProbe()).toBe("<span></span>");
  });
});
