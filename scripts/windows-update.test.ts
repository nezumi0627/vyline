import { expect, test } from "bun:test";
import { newestVersion, translator } from "./windows-update.js";

const release = (tag_name: string, extra = {}) => ({ tag_name, prerelease: false, ...extra });

test("今の版と同じチャンネルの、新しい版だけを選ぶ", () => {
  const releases = [
    release("v1.2.9"),
    release("v1.2.10"),
    release("v1.3.0", { draft: true }),
    release("v1.4.0-beta.1", { prerelease: true }),
    release("v9.0.0-rc.1"),
    release("not-a-version"),
  ];
  expect(newestVersion(releases, "1.2.4")).toBe("1.2.10");
  expect(newestVersion(releases, "1.2.10")).toBeNull();
  expect(newestVersion(releases, "1.3.0-beta.2")).toBe("1.4.0-beta.1");
});

test("OS の言語のカタログを使い、無い言語は日本語で出す", () => {
  expect(translator("ja-JP")("Vyline {{version}} に更新", { version: "1.2.5" })).toBe(
    "Vyline 1.2.5 に更新",
  );
  expect(translator("en-US")("Vyline {{version}} に更新", { version: "1.2.5" })).toBe(
    "Update to Vyline 1.2.5",
  );
  expect(translator("zh-Hant-TW")("Vyline を終了")).toBe("結束 Vyline");
  expect(translator("pt-PT")("Vyline を終了")).toBe("Sair do Vyline");
  expect(translator("nl-NL")("Vyline を終了")).toBe("Vyline を終了");
});
