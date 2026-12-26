import { describe, expect, test } from "bun:test";
import { createSendContext } from "./context.js";
import type { StoreGet, StoreSet } from "../state.js";

type MutableState = {
  settings: { plainSendAutoFallback?: boolean };
  messages: Array<{ id: string; status?: string; deliveryError?: string }>;
  notices: string[];
};

/** 最小の store モックで送信用コンテキストを作る。 */
function makeContext(state: MutableState) {
  const get = (() => ({
    settings: state.settings,
    messages: state.messages,
    showNotice: (text: string) => {
      state.notices.push(text);
    },
  })) as unknown as StoreGet;
  const set = ((updater: (s: MutableState) => Partial<MutableState>) => {
    Object.assign(state, updater(state));
  }) as unknown as StoreSet;
  return createSendContext(set, get);
}

describe("平文フォールバックの確認まわり", () => {
  test("plainAutoFallbackEnabled は設定がオンのときだけ true", () => {
    const off = makeContext({ settings: {}, messages: [], notices: [] });
    expect(off.plainAutoFallbackEnabled()).toBe(false);
    const on = makeContext({
      settings: { plainSendAutoFallback: true },
      messages: [],
      notices: [],
    });
    expect(on.plainAutoFallbackEnabled()).toBe(true);
  });

  test("plainConfirmReasonText は reason ごとに文言を返す", () => {
    const ctx = makeContext({ settings: {}, messages: [], notices: [] });
    expect(ctx.plainConfirmReasonText("peer-no-e2ee")).toContain(
      "暗号化（E2EE）に対応していません",
    );
    expect(ctx.plainConfirmReasonText("server-disabled")).toContain("サーバー側で暗号化が無効");
    expect(ctx.plainConfirmReasonText("multi-image")).toContain("複数画像は暗号化なし");
    expect(ctx.plainConfirmReasonText("encrypt-failed")).toContain("暗号化に失敗しました");
    expect(ctx.plainConfirmReasonText(undefined)).toContain("暗号化に失敗しました");
  });

  test("plainConfirmReason は 409 の reason だけを返す", () => {
    const ctx = makeContext({ settings: {}, messages: [], notices: [] });
    expect(
      ctx.plainConfirmReason({ plainSendRequiresConfirmation: true, reason: "peer-no-e2ee" }),
    ).toBe("peer-no-e2ee");
    expect(ctx.plainConfirmReason({ plainSendRequiresConfirmation: true })).toBe("encrypt-failed");
    expect(
      ctx.plainConfirmReason({ plainSendRequiresConfirmation: false, reason: "peer-no-e2ee" }),
    ).toBe(undefined);
    expect(ctx.plainConfirmReason({ ok: false })).toBe(undefined);
    expect(ctx.plainConfirmReason(null)).toBe(undefined);
  });

  test("requestPlainConfirmation は確認済みチャットではダイアログなしで true", () => {
    const ctx = makeContext({ settings: {}, messages: [], notices: [] });
    const calls: string[] = [];
    const origConfirm = globalThis.window?.confirm;
    (globalThis as { window?: { confirm: (msg: string) => boolean } }).window = {
      confirm: (msg: string) => {
        calls.push(msg);
        return true;
      },
    };
    try {
      expect(ctx.requestPlainConfirmation("c1", "peer-no-e2ee")).toBe(true);
      expect(calls).toHaveLength(1);
      // 2 回目は確認済みなのでダイアログが出ない。
      expect(ctx.requestPlainConfirmation("c1", "peer-no-e2ee")).toBe(true);
      expect(calls).toHaveLength(1);
    } finally {
      if (origConfirm) {
        (globalThis as { window?: { confirm: (msg: string) => boolean } }).window = {
          confirm: origConfirm,
        };
      } else {
        delete (globalThis as { window?: unknown }).window;
      }
    }
  });

  test("requestPlainConfirmation でキャンセルすると false を返す", () => {
    const ctx = makeContext({ settings: {}, messages: [], notices: [] });
    (globalThis as { window?: { confirm: (msg: string) => boolean } }).window = {
      confirm: () => false,
    };
    try {
      expect(ctx.requestPlainConfirmation("c1", "peer-no-e2ee")).toBe(false);
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });

  test("markPlainDeclined はバブルを失敗にし、送信しなかった旨を知らせる", () => {
    const state: MutableState = {
      settings: {},
      messages: [{ id: "t1", status: "sending" }],
      notices: [],
    };
    const ctx = makeContext(state);
    ctx.markPlainDeclined("t1");
    expect(state.messages[0]?.status).toBe("failed");
    expect(state.messages[0]?.deliveryError).toBe("暗号化できなかったため送信しませんでした");
    expect(state.notices).toEqual(["暗号化できなかったため送信しませんでした"]);
  });
});
