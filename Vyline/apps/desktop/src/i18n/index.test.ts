import { afterAll, beforeAll, expect, test } from "bun:test";
import { getIntlLocale, initializeI18n, tr, UI_LANGUAGES } from "./index.js";

const originalDocument = globalThis.document;
beforeAll(() => {
  globalThis.document = { documentElement: { lang: "" } } as unknown as Document;
});
afterAll(async () => {
  await initializeI18n("ja");
  globalThis.document = originalDocument;
});

test("every catalog entry is shown in its language", async () => {
  for (const { code } of UI_LANGUAGES) {
    if (code === "system" || code === "ja") continue;
    await initializeI18n(code);
    expect(getIntlLocale()).toBe(code);
    expect(document.documentElement.lang).toBe(code);
    const catalog: Record<string, string> = await Bun.file(
      new URL(`./locales/${code}.json`, import.meta.url),
    ).json();
    for (const [source, translation] of Object.entries(catalog)) {
      expect(tr(source), `${code} ${source}`).toBe(translation || source);
    }
  }
});

test("falls back to the Japanese source", async () => {
  await initializeI18n("en");
  expect(tr("カタログに無い文言")).toBe("カタログに無い文言");
  expect(tr("constructor")).toBe("constructor");
  await initializeI18n("ja");
  expect(tr("設定")).toBe("設定");
});

test("embeds values as they are", () => {
  expect(tr("「{{name}}」をブロックしますか？", { name: "$& <b> {{name}}" })).toBe(
    "「$& <b> {{name}}」をブロックしますか？",
  );
  expect(tr("{{total}}人を招待しました", { total: 0 })).toBe("0人を招待しました");
  expect(tr("{{total}}人を招待しました", {})).toBe("人を招待しました");
  expect(tr("{{total}}人を招待しました")).toBe("{{total}}人を招待しました");
});
