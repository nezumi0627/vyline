const STICKER_CDN = "https://stickershop.line-scdn.net/stickershop/v1";
const STICON_CDN = "https://stickershop.line-scdn.net/sticonshop/v1";

export function stickerPackMetadataUrl(packageId: string): string {
  return `${STICKER_CDN}/product/${encodeURIComponent(packageId)}/android/productInfo.meta`;
}

export function stickerAssetUrl(stickerId: string, animated = false): string {
  const platform = animated ? "ANDROID" : "android";
  const asset = animated ? "sticker_animation.png" : "sticker.png";
  return `${STICKER_CDN}/sticker/${encodeURIComponent(stickerId)}/${platform}/${asset}`;
}

export function sticonPackMetadataUrl(packageId: string): string {
  return `${STICON_CDN}/sticon/${encodeURIComponent(packageId)}/ANDROID/meta.json`;
}

export function sticonAssetUrl(packageId: string, sticonId: string): string {
  return `${STICON_CDN}/sticon/${encodeURIComponent(packageId)}/android/${encodeURIComponent(sticonId)}.png`;
}
