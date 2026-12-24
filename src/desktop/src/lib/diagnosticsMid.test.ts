import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "bun:test";
import {
  resolveDiagnosticsMid,
  useResolvedDiagnosticsMid,
  type DiagnosticsStoreSelector,
} from "./diagnosticsMid";

// renderToStaticMarkup では zustand の selector が初期状態しか見ないため
// （getServerSnapshot は getInitialState）、フックの解決ロジックは
// useResolvedDiagnosticsMid の selector 引数に偽の store 状態を渡して検証する。
// useEffect（プロフィール取得）は SSR では走らないので、同期解決の範囲をテストする。
// mock.module("./store.js") は使わない: 同一 bun test プロセス内の他ファイルにも漏れ、
// mock.restore() でも後続ファイルには戻らず store 系テストが
// useStore.setState is not a function で全滅するため。
type FakeStoreState = {
  self: { mid?: string };
  accountId: string | null;
  updateSelf: (patch: { mid: string }) => void;
};

function fakeSelector(state: FakeStoreState): DiagnosticsStoreSelector {
  return ((selector: (s: FakeStoreState) => unknown) =>
    selector(state)) as unknown as DiagnosticsStoreSelector;
}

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
  function renderProbe(state: FakeStoreState) {
    function Probe() {
      const mid = useResolvedDiagnosticsMid(fakeSelector(state));
      return createElement("span", null, mid ?? "");
    }
    return renderToStaticMarkup(createElement(Probe));
  }

  test("returns the profile MID from the store", () => {
    expect(
      renderProbe({
        self: { mid: "u11111111111111111111111111111111" },
        accountId: "local-account-id",
        updateSelf: () => {},
      }),
    ).toBe("<span>u11111111111111111111111111111111</span>");
  });

  test("falls back to the account ID when it is itself a MID", () => {
    expect(
      renderProbe({
        self: {},
        accountId: "u22222222222222222222222222222222",
        updateSelf: () => {},
      }),
    ).toBe("<span>u22222222222222222222222222222222</span>");
  });

  test("returns undefined when neither the profile MID nor the account ID is a MID", () => {
    expect(renderProbe({ self: {}, accountId: "local-account-id", updateSelf: () => {} })).toBe(
      "<span></span>",
    );
  });
});
