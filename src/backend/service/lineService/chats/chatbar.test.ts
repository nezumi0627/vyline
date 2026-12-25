import { describe, expect, test } from "bun:test";
import { fetchBuddyChatBar } from "./chatbar.js";
import type { LineClient } from "./types.js";

const BUDDY_MID = "u00000000000000000000000000000abc";

function fakeClient(overrides: {
  detail?: unknown;
  chatBar?: unknown;
  detailError?: Error;
  chatBarError?: Error;
  calls?: { detail: unknown[]; chatBar: unknown[] };
}): LineClient {
  const calls = overrides.calls ?? { detail: [], chatBar: [] };
  const buddy = {
    getBuddyDetailWithPersonal: async (arg: unknown) => {
      calls.detail.push(arg);
      if (overrides.detailError) throw overrides.detailError;
      return overrides.detail;
    },
    getBuddyChatBarV2: async (arg: unknown) => {
      calls.chatBar.push(arg);
      if (overrides.chatBarError) throw overrides.chatBarError;
      return overrides.chatBar;
    },
  };
  return { base: { buddy } } as unknown as LineClient;
}

const detailWithMenu = {
  buddyDetail: { showRichMenu: true, richMenuRevision: 1798089543 },
  personalDetail: { richMenuId: "richmenu-abc" },
};

const chatBar = {
  barItems: [],
} as unknown as import("@vyline-dev/protocol/line-types").BuddyChatBar;

describe("fetchBuddyChatBar", () => {
  test("2段呼びでチャットバーを返す", async () => {
    const calls: { detail: unknown[]; chatBar: unknown[] } = { detail: [], chatBar: [] };
    const client = fakeClient({ detail: detailWithMenu, chatBar, calls });
    const result = await fetchBuddyChatBar(client, BUDDY_MID);
    expect(result).toEqual({
      showRichMenu: true,
      richMenuId: "richmenu-abc",
      chatBar,
    });
    expect(calls.detail).toEqual([{ buddyMid: BUDDY_MID, attributeSet: ["RICH_MENU_ID"] }]);
    expect(calls.chatBar).toEqual([
      {
        request: {
          buddyMid: BUDDY_MID,
          chatBarRevision: 1798089543,
          richMenuId: "richmenu-abc",
        },
      },
    ]);
  });

  test("showRichMenu が false でも richMenuId が無ければ getBuddyChatBarV2 を呼ばない", async () => {
    const calls: { detail: unknown[]; chatBar: unknown[] } = { detail: [], chatBar: [] };
    const client = fakeClient({
      detail: {
        buddyDetail: { showRichMenu: false, richMenuRevision: 0 },
        personalDetail: { richMenuId: "" },
      },
      chatBar,
      calls,
    });
    const result = await fetchBuddyChatBar(client, BUDDY_MID);
    expect(result).toEqual({ showRichMenu: false, richMenuId: null, chatBar: null });
    expect(calls.chatBar).toEqual([]);
  });

  test("showRichMenu が false でも richMenuId があれば getBuddyChatBarV2 を呼ぶ", async () => {
    const calls: { detail: unknown[]; chatBar: unknown[] } = { detail: [], chatBar: [] };
    const client = fakeClient({
      detail: {
        buddyDetail: { showRichMenu: false, richMenuRevision: 1798089543 },
        personalDetail: { richMenuId: "richmenu-abc" },
      },
      chatBar,
      calls,
    });
    const result = await fetchBuddyChatBar(client, BUDDY_MID);
    expect(result).toEqual({
      showRichMenu: false,
      richMenuId: "richmenu-abc",
      chatBar,
    });
    expect(calls.chatBar).toEqual([
      {
        request: {
          buddyMid: BUDDY_MID,
          chatBarRevision: 1798089543,
          richMenuId: "richmenu-abc",
        },
      },
    ]);
  });

  test("richMenuId が無ければ getBuddyChatBarV2 を呼ばない", async () => {
    const calls: { detail: unknown[]; chatBar: unknown[] } = { detail: [], chatBar: [] };
    const client = fakeClient({
      detail: {
        buddyDetail: { showRichMenu: true, richMenuRevision: 1798089543 },
        personalDetail: { richMenuId: "" },
      },
      chatBar,
      calls,
    });
    const result = await fetchBuddyChatBar(client, BUDDY_MID);
    expect(result).toEqual({ showRichMenu: true, richMenuId: null, chatBar: null });
    expect(calls.chatBar).toEqual([]);
  });

  test("getBuddyDetailWithPersonal の失敗は例外にせず null を返す", async () => {
    const client = fakeClient({ detailError: new Error("TalkException") });
    const result = await fetchBuddyChatBar(client, BUDDY_MID);
    expect(result).toEqual({ showRichMenu: false, richMenuId: null, chatBar: null });
  });

  test("getBuddyChatBarV2 の失敗は例外にせず richMenuId だけ返す", async () => {
    const client = fakeClient({ detail: detailWithMenu, chatBarError: new Error("TalkException") });
    const result = await fetchBuddyChatBar(client, BUDDY_MID);
    expect(result).toEqual({ showRichMenu: true, richMenuId: "richmenu-abc", chatBar: null });
  });
});
