import { describe, expect, test } from "bun:test";
import { chatListPreviewText } from "./streamerDisplay.js";
import {
  displayName,
  memberDisplayName,
  shouldMaskStreamerAvatars,
  useStore,
  type Chat,
} from "./store.js";

function setStreamerSettings(settings: {
  streamerMode?: boolean;
  streamerMaskNames?: boolean;
  streamerMaskAvatars?: boolean;
}) {
  useStore.setState((s) => ({
    settings: { ...s.settings, ...settings },
  }));
}

function friendChat(name: string): Chat {
  return { type: "friend", isSelf: false, name } as unknown as Chat;
}

function groupChat(name: string): Chat {
  return { type: "group", isSelf: false, name } as unknown as Chat;
}

describe("chatListPreviewText", () => {
  test("配信者モード OFF: プレビュー本文を出す", () => {
    expect(chatListPreviewText({ text: "こんにちは", time: 1000 }, undefined, false)).toBe(
      "こんにちは",
    );
  });

  test("配信者モード OFF: プレビューが無ければステータスを出す", () => {
    expect(chatListPreviewText(null, "外出中", false)).toBe("外出中");
  });

  test("配信者モード OFF: どちらも無ければ空文字", () => {
    expect(chatListPreviewText(null, undefined, false)).toBe("");
  });

  test("配信者モード ON: プレビュー本文を出さない", () => {
    expect(chatListPreviewText({ text: "こんにちは", time: 1000 }, undefined, true)).toBe("");
  });

  test("配信者モード ON: ステータスも出さない", () => {
    expect(chatListPreviewText(null, "外出中", true)).toBe("");
  });
});

describe("配信者モードの名前マスク", () => {
  test("配信者モード ON・名前マスク ON: 友だちは「友だち」、グループは「グループ」", () => {
    setStreamerSettings({ streamerMode: true, streamerMaskNames: true });
    expect(displayName(friendChat("るか"), true)).toBe("友だち");
    expect(displayName(groupChat("家族グループ"), true)).toBe("グループ");
    expect(memberDisplayName("るか", true)).toBe("メンバー");
  });

  test("配信者モード ON・名前マスク OFF: 本名を出す", () => {
    setStreamerSettings({ streamerMode: true, streamerMaskNames: false });
    expect(displayName(friendChat("るか"), true)).toBe("るか");
    expect(memberDisplayName("るか", true)).toBe("るか");
  });

  test("配信者モード OFF: 本名を出す", () => {
    setStreamerSettings({ streamerMode: false, streamerMaskNames: true });
    expect(displayName(friendChat("るか"), false)).toBe("るか");
    expect(memberDisplayName("るか", false)).toBe("るか");
  });

  test("名前が空なら配信者モードに関わらず「メンバー」", () => {
    setStreamerSettings({ streamerMode: false, streamerMaskNames: true });
    expect(memberDisplayName("", false)).toBe("メンバー");
  });
});

describe("配信者モードのアバターマスク", () => {
  test("配信者モード ON・アバターマスク ON: 隠す", () => {
    setStreamerSettings({ streamerMode: true, streamerMaskAvatars: true });
    expect(shouldMaskStreamerAvatars(true)).toBe(true);
  });

  test("配信者モード ON・アバターマスク OFF: 隠さない", () => {
    setStreamerSettings({ streamerMode: true, streamerMaskAvatars: false });
    expect(shouldMaskStreamerAvatars(true)).toBe(false);
  });

  test("配信者モード OFF: 隠さない", () => {
    setStreamerSettings({ streamerMode: false, streamerMaskAvatars: true });
    expect(shouldMaskStreamerAvatars(false)).toBe(false);
  });
});
