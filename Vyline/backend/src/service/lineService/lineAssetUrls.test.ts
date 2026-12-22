import { expect, test } from "bun:test";
import {
  stickerAssetUrl,
  stickerPackMetadataUrl,
  sticonAssetUrl,
  sticonPackMetadataUrl,
} from "./lineAssetUrls.js";

test("LINE sticker and sticon asset URL builders preserve existing CDN paths", () => {
  expect(stickerPackMetadataUrl("123")).toBe(
    "https://stickershop.line-scdn.net/stickershop/v1/product/123/android/productInfo.meta",
  );
  expect(stickerAssetUrl("456")).toBe(
    "https://stickershop.line-scdn.net/stickershop/v1/sticker/456/android/sticker.png",
  );
  expect(stickerAssetUrl("456", true)).toBe(
    "https://stickershop.line-scdn.net/stickershop/v1/sticker/456/ANDROID/sticker_animation.png",
  );
  expect(sticonPackMetadataUrl("789")).toBe(
    "https://stickershop.line-scdn.net/sticonshop/v1/sticon/789/ANDROID/meta.json",
  );
  expect(sticonAssetUrl("789", "10")).toBe(
    "https://stickershop.line-scdn.net/sticonshop/v1/sticon/789/android/10.png",
  );
});

test("asset URL builders encode path parameters instead of splicing them raw", () => {
  expect(stickerPackMetadataUrl("1/2?x=1")).toBe(
    "https://stickershop.line-scdn.net/stickershop/v1/product/1%2F2%3Fx%3D1/android/productInfo.meta",
  );
  expect(stickerAssetUrl("a/b")).toBe(
    "https://stickershop.line-scdn.net/stickershop/v1/sticker/a%2Fb/android/sticker.png",
  );
  expect(sticonAssetUrl("p/q", "s?t")).toBe(
    "https://stickershop.line-scdn.net/sticonshop/v1/sticon/p%2Fq/android/s%3Ft.png",
  );
});
