/**
 * components/e2ee-self-key-dialog.test.tsx — #541 自己鍵ダイアログの表示。
 *
 * #539 の相手鍵変更ダイアログとは別系統。こちらは自分の鍵が対象で、
 * 新旧フィンガープリントも [新しい鍵を信頼して再送信] も無い。
 * 代わりに [鍵の状態を再確認する] で送信鍵の選び直しを行う。
 *
 * View を props で直接描く（zustand の SSR スナップショットは初期状態を
 * 返すため、store 経由では描けない）。
 */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, test } from "bun:test";
import i18n from "i18next";
import { E2EESelfKeyDialogView, type E2EESelfKeyDialogNote } from "./e2ee-self-key-dialog.js";

// tr() は i18n 未初期化だと補間なしの原文を返すため、ja で初期化する。
// 空リソース + defaultValue により日本語原文が補間付きで返る。
beforeAll(async () => {
  if (!i18n.isInitialized) {
    await i18n.init({
      lng: "ja",
      fallbackLng: "ja",
      resources: { ja: { translation: {} } },
      interpolation: { escapeValue: false },
      returnEmptyString: false,
    });
  }
});

const noop = () => undefined;

function render(note: E2EESelfKeyDialogNote | null = null): string {
  return renderToStaticMarkup(
    createElement(E2EESelfKeyDialogView, {
      mismatch: { keyId: 7 },
      rechecking: false,
      note,
      onClose: noop,
      onRecheck: noop,
    }),
  );
}

test("mismatch があると鍵 ID と説明、[鍵の状態を再確認する] [閉じる] を出す", () => {
  const html = render();
  expect(html).toContain("自分の暗号化鍵がサーバーと一致しません");
  expect(html).toContain("鍵 ID 7");
  expect(html).toContain("鍵の状態を再確認する");
  expect(html).toContain("閉じる");
  // #539 の相手鍵フローではないため、再送信の導線は無い
  expect(html).not.toContain("新しい鍵を信頼して再送信");
  expect(html).not.toContain("以前の鍵");
});

test("再確認で送信鍵は確認できたが不一致が残る場合はその旨を出す", () => {
  const html = render({ kind: "remains", senderKeyId: 11 });
  expect(html).toContain("鍵 ID 11");
  expect(html).toContain("鍵 ID 7");
  expect(html).toContain("不一致は残っています");
});

test("再確認の失敗はエラーメッセージを出す", () => {
  const html = render({ kind: "failed", message: "鍵の再確認に失敗しました" });
  expect(html).toContain("鍵の再確認に失敗しました");
});
