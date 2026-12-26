import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ChatBar,
  extractRichAction,
  handleChatBarTap,
  shouldShowChatBar,
  type ChatBarHandlers,
} from "./chat-bar";
import type { ChatBarItem } from "@/api/line/chats";

const noopHandlers: ChatBarHandlers = {
  onOpenUrl: () => {},
  onSendMessage: () => {},
};

function renderBar(barItems: ChatBarItem[]) {
  return renderToStaticMarkup(createElement(ChatBar, { barItems, ...noopHandlers }));
}

// ─── 表示条件 ───

test("公式アカウントで barItems があるときだけチャットバーを表示する", () => {
  expect(
    shouldShowChatBar(true, { barItems: [{ web: { label: "a", url: "https://example.com" } }] }),
  ).toBe(true);
  expect(
    shouldShowChatBar(false, { barItems: [{ web: { label: "a", url: "https://example.com" } }] }),
  ).toBe(false);
  expect(
    shouldShowChatBar(undefined, {
      barItems: [{ web: { label: "a", url: "https://example.com" } }],
    }),
  ).toBe(false);
  expect(shouldShowChatBar(true, { barItems: [] })).toBe(false);
  expect(shouldShowChatBar(true, null)).toBe(false);
  expect(shouldShowChatBar(true, undefined)).toBe(false);
});

test("web と rich のラベルを表示する", () => {
  const html = renderBar([
    { web: { label: "ポイント", url: "https://example.com/point" } },
    { rich: { label: "クーポン", body: "{}", selected: false } },
  ]);
  expect(html).toMatch(/ポイント/);
  expect(html).toMatch(/クーポン/);
  expect(html).toMatch(/<button\b/);
});

test("barItems が空のときは何も表示しない", () => {
  expect(renderBar([])).toBe("");
});

// ─── rich の body の読み取り（防御的） ───

test("body の uri アクションを取り出す", () => {
  expect(
    extractRichAction(JSON.stringify({ action: { type: "uri", uri: "https://example.com/x" } })),
  ).toEqual({ url: "https://example.com/x" });
});

test("body の message アクションを取り出す", () => {
  expect(
    extractRichAction(JSON.stringify({ action: { type: "message", text: "こんにちは" } })),
  ).toEqual({ text: "こんにちは" });
});

test("body が素の URL ならそれを開く", () => {
  expect(extractRichAction("https://example.com/y")).toEqual({ url: "https://example.com/y" });
});

test("形式が不明な body は無視し、クラッシュしない", () => {
  expect(extractRichAction("not json at all")).toBeNull();
  expect(
    extractRichAction(JSON.stringify({ action: { type: "postback", data: "x=1" } })),
  ).toBeNull();
  expect(extractRichAction("")).toBeNull();
  expect(extractRichAction("{invalid")).toBeNull();
});

// ─── タップ動作 ───

test("web のタップで URL を開く", () => {
  const opened: string[] = [];
  handleChatBarTap(
    { web: { label: "ポイント", url: "https://example.com/point" } },
    { onOpenUrl: (url) => opened.push(url), onSendMessage: () => {} },
  );
  expect(opened).toEqual(["https://example.com/point"]);
});

test("rich のタップで body の message アクションを送る", () => {
  const sent: string[] = [];
  handleChatBarTap(
    {
      rich: {
        label: "あいさつ",
        body: JSON.stringify({ action: { type: "message", text: "こんにちは" } }),
        selected: false,
      },
    },
    { onOpenUrl: () => {}, onSendMessage: (text) => sent.push(text) },
  );
  expect(sent).toEqual(["こんにちは"]);
});

test("rich のタップで body の uri アクションを開く", () => {
  const opened: string[] = [];
  handleChatBarTap(
    {
      rich: {
        label: "サイト",
        body: JSON.stringify({ action: { type: "uri", uri: "https://example.com/z" } }),
        selected: false,
      },
    },
    { onOpenUrl: (url) => opened.push(url), onSendMessage: () => {} },
  );
  expect(opened).toEqual(["https://example.com/z"]);
});

test("形式が不明な rich のタップは何もしない", () => {
  const opened: string[] = [];
  const sent: string[] = [];
  handleChatBarTap(
    { rich: { label: "不明", body: "???", selected: false } },
    { onOpenUrl: (url) => opened.push(url), onSendMessage: (text) => sent.push(text) },
  );
  expect(opened).toEqual([]);
  expect(sent).toEqual([]);
});

test("widgetList のタップは v1 では何もしない", () => {
  const opened: string[] = [];
  const sent: string[] = [];
  handleChatBarTap(
    { widgetList: { label: "ウィジェット", widgets: [], selected: false } },
    { onOpenUrl: (url) => opened.push(url), onSendMessage: (text) => sent.push(text) },
  );
  expect(opened).toEqual([]);
  expect(sent).toEqual([]);
});
