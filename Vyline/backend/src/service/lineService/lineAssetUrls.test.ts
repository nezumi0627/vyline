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
