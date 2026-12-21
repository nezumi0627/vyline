/**
 * components/e2ee-self-key-banner.test.tsx — #541 自己鍵バナーの表示。
 *
 * mismatch はアカウント単位の警告バナー、unverified は控えめな表示。
 * #539 の相手鍵変更ダイアログのテストとは別系統（自己鍵が対象で、
 * 相手 mid・フィンガープリントは無い）。
 *
 * View を props で直接描く（zustand の SSR スナップショットは初期状態を
 * 返すため、store 経由では描けない）。
 */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, test } from "bun:test";
import i18n from "i18next";
import { E2EESelfKeyBannerView } from "./e2ee-self-key-banner.js";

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

function render(props: {
  mismatch?: { keyId: number | string } | null;
  unverified?: { keyId: number | string } | null;
}): string {
  return renderToStaticMarkup(
    createElement(E2EESelfKeyBannerView, {
      mismatch: props.mismatch ?? null,
      unverified: props.unverified ?? null,
      rechecking: false,
      onOpenDialog: noop,
      onRecheck: noop,
      onDismissUnverified: noop,
    }),
  );
}

test("何も無ければ何も描かない", () => {
  expect(render({})).toBe("");
});

test("mismatch は警告バナーに鍵 ID と [詳細] [鍵の状態を再確認する] を出す", () => {
  const html = render({ mismatch: { keyId: 7 } });
  expect(html).toContain("自分の暗号化鍵がサーバーと一致しません");
  expect(html).toContain("鍵 ID 7");
  expect(html).toContain("詳細");
  expect(html).toContain("鍵の状態を再確認する");
});

test("unverified は控えめな表示で、送信を止める文言は無い", () => {
  const html = render({ unverified: { keyId: 8 } });
  expect(html).toContain("暗号化鍵を確認できませんでした");
  expect(html).toContain("鍵 ID 8");
  expect(html).not.toContain("自分の暗号化鍵がサーバーと一致しません");
});

test("両方あるときは両方出す", () => {
  const html = render({ mismatch: { keyId: 7 }, unverified: { keyId: 8 } });
  expect(html).toContain("鍵 ID 7");
  expect(html).toContain("鍵 ID 8");
});
