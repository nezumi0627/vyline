import type { EmojiMeta, MentionMeta } from "./internal-types.ts";
import type { DecorationsData } from "./types.ts";

export function stickerUrl(stickerId: string, animated: boolean): string {
  const asset = animated ? "sticker_animation.png" : "sticker.png";
  return `https://stickershop.line-scdn.net/stickershop/v1/sticker/${stickerId}/android/${asset}`;
}

export function sticonUrl(productId: string, sticonId: string): string {
  return `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${productId}/android/${sticonId}.png`;
}

export function getTextDecorations(
  text: string | undefined,
  metadata?: Record<string, string>,
): DecorationsData[] {
  const mention = metadata?.MENTION
    ? (JSON.parse(metadata.MENTION) as MentionMeta["MENTION"])
    : undefined;
  const mentions = mention?.MENTIONEES ?? [];
  const replace = metadata?.REPLACE
    ? (JSON.parse(metadata.REPLACE) as EmojiMeta["REPLACE"])
    : undefined;
  const emojiResources = replace?.sticon?.resources ?? [];
  const splits: { start: number; end: number; mention?: number; emoji?: number }[] = [];

  mentions.forEach((entry, i) => {
    splits.push({ start: Number.parseInt(entry.S), end: Number.parseInt(entry.E), mention: i });
  });
  emojiResources.forEach((entry, i) => {
    splits.push({ start: entry.S, end: entry.E, emoji: i });
  });

  const result: DecorationsData[] = [];
  let lastSplit = 0;
  splits
    .sort((a, b) => a.start - b.start)
    .forEach((split) => {
      if (split.start > lastSplit) {
        result.push({ text: text?.substring(lastSplit, split.start) as string });
      }
      const content: DecorationsData = { text: text?.substring(split.start, split.end) as string };
      if (typeof split.emoji === "number") {
        const emoji = emojiResources[split.emoji];
        content.emoji = { ...emoji, url: sticonUrl(emoji.productId, emoji.sticonId) };
      } else if (typeof split.mention === "number") {
        const entry = mentions[split.mention];
        content.mention = entry.M ? { mid: entry.M } : { all: !!entry.A };
      }
      result.push(content);
      lastSplit = Math.max(lastSplit, split.end);
    });
  result.push({ text: text?.substring(lastSplit) as string });
  return result;
}
