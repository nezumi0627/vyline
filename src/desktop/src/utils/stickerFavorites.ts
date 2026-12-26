import type { Preferences } from "@vyline/types";

/** スタンプ / 絵文字のお気に入り。設定としてサーバーに保存する (lib/store/preferences.ts)。 */
export type StickerFavorite = NonNullable<Preferences["stickerFavorites"]>[number];

/** スタンプ / 絵文字の LINE Store URL */
export function lineStoreUrl(type: "sticker" | "emoji", packageId: string): string {
  const product = type === "sticker" ? "stickershop" : "sticonshop";
  return `https://store.line.me/${product}/product/${packageId}`;
}
