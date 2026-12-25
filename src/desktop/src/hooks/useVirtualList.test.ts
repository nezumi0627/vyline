import { expect, test } from "bun:test";
import { calculateVisibleRange, maxScrollTop } from "./useVirtualList.js";

test("maxScrollTop is the bottom scroll position, clamped at zero", () => {
  const el = (scrollHeight: number, clientHeight: number) =>
    ({ scrollHeight, clientHeight }) as HTMLElement;
  expect(maxScrollTop(el(1000, 400))).toBe(600);
  expect(maxScrollTop(el(300, 400))).toBe(0);
  expect(maxScrollTop(el(400, 400))).toBe(0);
});

test("virtualized window includes more rows when the viewport grows without scrolling", () => {
  const offsets = Array.from({ length: 100 }, (_, index) => index * 10);
  const narrow = calculateVisibleRange(offsets, 200, 100, 0);
  const expanded = calculateVisibleRange(offsets, 200, 300, 0);

  expect(narrow).toEqual({ startIdx: 20, endIdx: 31 });
  expect(expanded).toEqual({ startIdx: 20, endIdx: 51 });
});

test("keeps a tall row that intersects the viewport start", () => {
  const offsets = [0, 320, 380, 440];
  expect(calculateVisibleRange(offsets, 100, 100, 0)).toEqual({ startIdx: 0, endIdx: 2 });
});

test("keeps a last row taller than the viewport when scrolled to the bottom", () => {
  // 最後の行 (offset 200、高さ 2000) の上端が開始位置 (scrollTop − overscan × 60) より上にあっても、その行を残す。
  // 行の上端だけで判定すると範囲が空になり、一覧の高さが縮んで先頭へ戻る。
  const offsets = [0, 100, 200];
  expect(calculateVisibleRange(offsets, 1400, 800, 10)).toEqual({ startIdx: 2, endIdx: 3 });
});
