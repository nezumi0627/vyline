/**
 * message-bubble/reactions.tsx — リアクション表示。message-bubble.tsx から移動（変更なし）。
 */

import type { Message } from "@/lib/store";
import { cn } from "@/lib/utils";
import { hideBrokenMedia } from "@/utils/lineMedia";

// MessageReactionType → 表示絵文字（LINE 公式: NICE=2 LOVE=3 FUN=4 AMAZING=5 SAD=6 OMG=7）
export const REACTION_EMOJI: Record<number, string> = {
  2: "👍",
  3: "❤️",
  4: "😆",
  5: "🎉",
  6: "😢",
  7: "😲",
};

// 見本画像の色と輪郭を抽出し、背景透過・高解像度化した標準リアクション
export const REACTION_ASSET: Record<number, string> = {
  2: "/reactions/line-nice.png",
  3: "/reactions/line-love.png",
  4: "/reactions/line-fun.png",
  5: "/reactions/line-amazing.png",
  6: "/reactions/line-sad.png",
  7: "/reactions/line-omg.png",
};

/** ローカル標準リアクション画像（未定義は空文字） */
export function reactionAssetUrl(type: number): string {
  return REACTION_ASSET[type] ?? "";
}

/** メニュー等で使う小さなリアクション画像 */
export function ReactionGlyph({ type }: { type: number }) {
  return (
    <span className="relative inline-flex h-4 w-4 items-center justify-center">
      <img
        src={reactionAssetUrl(type)}
        alt={REACTION_EMOJI[type] ?? ""}
        loading="lazy"
        draggable={false}
        onError={hideBrokenMedia}
        className="absolute inset-0 h-full w-full object-contain"
      />
      <span className="hidden h-full w-full items-center justify-center text-xs">
        {REACTION_EMOJI[type] ?? "…"}
      </span>
    </span>
  );
}

export function ReactionBadges({
  reactions,
  myMid,
  onReact,
  side,
}: {
  reactions: NonNullable<Message["reactions"]>;
  myMid?: string;
  onReact: (type: number, mine: boolean) => void;
  side: "left" | "right";
}) {
  const byType = new Map<number, { count: number; mine: boolean }>();
  for (const r of reactions) {
    const cur = byType.get(r.type) ?? { count: 0, mine: false };
    cur.count += 1;
    if (r.fromMid === myMid) cur.mine = true;
    byType.set(r.type, cur);
  }
  const entries = [...byType.entries()].filter(([t]) => REACTION_ASSET[t]);
  if (!entries.length) return null;
  return (
    <div
      className={cn(
        "mt-1 flex flex-wrap gap-1 px-1",
        side === "right" ? "justify-end" : "justify-start",
      )}
    >
      {entries.map(([type, { count, mine }]) => (
        <button
          key={type}
          type="button"
          onClick={() => onReact(type, mine)}
          className={cn(
            "flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs transition-colors hover:bg-[var(--vy-surface-2)]",
            mine &&
              "border-[var(--vy-accent)] bg-[color-mix(in_oklab,var(--vy-accent)_15%,transparent)]",
          )}
          style={{ borderColor: mine ? "var(--vy-accent)" : "var(--vy-border)" }}
          aria-label={mine ? "リアクションを取り消す" : "リアクション"}
        >
          <img
            src={reactionAssetUrl(type)}
            alt={REACTION_EMOJI[type]}
            loading="lazy"
            draggable={false}
            onError={hideBrokenMedia}
            className="h-4 w-4 object-contain"
          />
          <span className="hidden h-4 w-4 items-center justify-center text-sm">
            {REACTION_EMOJI[type]}
          </span>
          <span>{count}</span>
        </button>
      ))}
    </div>
  );
}
