import { describe, expect, test } from "bun:test";
import { buildPushPayload } from "./notify.js";
import { resolvePushDisplay } from "./pushDisplay.js";

describe("buildPushPayload", () => {
  const input = {
    chatMid: "c111",
    title: "家族",
    body: "るか: こんにちは",
    senderName: "るか",
    iconUrl: "https://profile.line-scdn.net/abc",
  };

  test("隠すモード OFF: 送信者名とアイコンを含む", () => {
    expect(buildPushPayload(input, false)).toEqual({
      title: "家族",
      body: "るか: こんにちは",
      chatMid: "c111",
      senderName: "るか",
      icon: "https://profile.line-scdn.net/abc",
    });
  });

  test("隠すモード ON: 汎用表示のみで送信者情報は含めない", () => {
    expect(buildPushPayload(input, true)).toEqual({
      title: "Vyline",
      body: "メッセージを受信しました",
      chatMid: "c111",
    });
  });

  test("送信者情報が無ければ senderName / icon を出さない", () => {
    expect(
      buildPushPayload({ chatMid: "u111", title: "Vyline", body: "こんにちは" }, false),
    ).toEqual({ title: "Vyline", body: "こんにちは", chatMid: "u111" });
  });

  test("https でないアイコン URL は含めない", () => {
    const payload = buildPushPayload(
      { chatMid: "u111", title: "るか", body: "こんにちは", iconUrl: "http://example.com/a.png" },
      false,
    );
    expect(payload.icon).toBeUndefined();
  });
});

describe("配信者モードとの統合", () => {
  const input = {
    chatMid: "u111",
    title: "るか",
    body: "こんにちは",
    senderName: "るか",
    iconUrl: "https://profile.line-scdn.net/abc",
  };

  // クライアントは実効フラグ（隠す設定 OR 配信者モード）を購読の
  // hideContent として送る。実効フラグの計算自体は
  // src/desktop/src/lib/pushHide.test.ts で検証している。
  test("配信者モード ON 時に送られる実効フラグ (hideContent=true): 汎用表示", () => {
    expect(buildPushPayload(input, true)).toEqual({
      title: "Vyline",
      body: "メッセージを受信しました",
      chatMid: "u111",
    });
  });

  test("配信者モード OFF・隠すモード OFF の実効フラグ (hideContent=false): 名前・アイコンを出す", () => {
    const payload = buildPushPayload(input, false);
    expect(payload.senderName).toBe("るか");
    expect(payload.icon).toBe("https://profile.line-scdn.net/abc");
  });
});

describe("resolvePushDisplay", () => {
  test("1:1: タイトルは送信者名、アイコンはアバター", async () => {
    const out = await resolvePushDisplay(
      "acc",
      { chatMid: "u111", senderMid: "u222", text: "こんにちは" },
      {
        getProfile: async () => ({
          displayName: "るか",
          thumbnailUrl: "https://profile.line-scdn.net/xyz",
        }),
      },
    );
    expect(out).toEqual({
      chatMid: "u111",
      title: "るか",
      body: "こんにちは",
      senderName: "るか",
      iconUrl: "https://profile.line-scdn.net/xyz",
    });
  });

  test("グループ: タイトルはグループ名、本文の先頭に送信者名", async () => {
    const out = await resolvePushDisplay(
      "acc",
      { chatMid: "c111", senderMid: "u222", text: "こんにちは" },
      {
        getProfile: async () => ({
          displayName: "るか",
          thumbnailUrl: "https://profile.line-scdn.net/xyz",
        }),
        getGroup: async () => ({ name: "家族", members: [] }),
      },
    );
    expect(out.title).toBe("家族");
    expect(out.body).toBe("るか: こんにちは");
    expect(out.senderName).toBe("るか");
    expect(out.iconUrl).toBe("https://profile.line-scdn.net/xyz");
  });

  test("グループ: 送信者名がプロフィールに無ければメンバー一覧から拾う", async () => {
    const out = await resolvePushDisplay(
      "acc",
      { chatMid: "c111", senderMid: "u222", text: "やっほー" },
      {
        getProfile: async () => null,
        getGroup: async () => ({
          name: "家族",
          members: [
            { mid: "u222", displayName: "るか", thumbnailUrl: "https://profile.line-scdn.net/m" },
          ],
        }),
      },
    );
    expect(out.title).toBe("家族");
    expect(out.body).toBe("るか: やっほー");
    expect(out.iconUrl).toBe("https://profile.line-scdn.net/m");
  });

  test("グループ名が不明: タイトルは送信者名にフォールバック", async () => {
    const out = await resolvePushDisplay(
      "acc",
      { chatMid: "c111", senderMid: "u222", text: "こんにちは" },
      {
        getProfile: async () => ({ displayName: "るか" }),
        getGroup: async () => null,
      },
    );
    expect(out.title).toBe("るか");
    expect(out.body).toBe("るか: こんにちは");
  });

  test("送信者もグループ名も不明: 汎用タイトル", async () => {
    const out = await resolvePushDisplay(
      "acc",
      { chatMid: "c111", senderMid: "u222", text: "こんにちは" },
      {
        getProfile: async () => null,
        getGroup: async () => null,
      },
    );
    expect(out).toEqual({ chatMid: "c111", title: "Vyline", body: "こんにちは" });
  });

  test("アバター無し: iconUrl を出さない", async () => {
    const out = await resolvePushDisplay(
      "acc",
      { chatMid: "u111", senderMid: "u222", text: "こんにちは" },
      {
        getProfile: async () => ({ displayName: "るか" }),
      },
    );
    expect(out.iconUrl).toBeUndefined();
    expect(out.title).toBe("るか");
  });

  test("本文が空: 既定文言", async () => {
    const out = await resolvePushDisplay(
      "acc",
      { chatMid: "u111", senderMid: "u222", text: "" },
      {
        getProfile: async () => ({ displayName: "るか" }),
      },
    );
    expect(out.body).toBe("新しいメッセージ");
  });

  test("キャッシュ読み込み失敗: 汎用表示にフォールバックし投げない", async () => {
    const out = await resolvePushDisplay(
      "acc",
      { chatMid: "u111", senderMid: "u222", text: "こんにちは" },
      {
        getProfile: async () => {
          throw new Error("boom");
        },
      },
    );
    expect(out).toEqual({ chatMid: "u111", title: "Vyline", body: "こんにちは" });
  });
});
