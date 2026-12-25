/**
 * message-bubble/text.tsx — 引用・テキスト装飾・メンション・ハイライト。message-bubble.tsx から移動（変更なし）。
 */

import { tr as uiText } from "@/i18n";
import { type Chat, type Message, memberDisplayName, useStore } from "@/lib/store";
import { segmentUnicodeEmoji } from "@/utils/lineSticon";
import { type DraftSegment, segmentTextWithMentions } from "@/utils/mention";
import { mentionLabel } from "../message-bubble-helpers";
import { splitMessageUrls } from "@/lib/messageUrls";
import { InlineUrl } from "./links.js";

export function ReplyQuote({
  author,
  snippet,
  onJump,
}: {
  author: string;
  snippet: string;
  onJump: () => void;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onJump();
      }}
      className="mb-2 w-full overflow-hidden rounded-lg border-l-2 px-2 py-1.5 text-left text-xs opacity-90 transition-colors hover:bg-[color-mix(in_oklab,var(--vy-accent)_12%,transparent)] focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)] focus-visible:outline-none"
      style={{
        borderColor: "var(--vy-accent)",
        background: "color-mix(in oklab, var(--vy-text) 8%, transparent)",
      }}
      aria-label={`${author} への返信 — 元メッセージへ移動`}
    >
      <p className="font-semibold" style={{ color: "var(--vy-accent)" }}>
        {author}
      </p>
      <p className="line-clamp-2 opacity-80">{snippet}</p>
    </button>
  );
}

/** 通常テキスト内の Unicode 絵文字を LINE サイズ感（1.15em）で一貫描画 */
export function TextRuns({ value }: { value: string }) {
  const settings = useStore((s) => s.settings);
  const visibleText =
    settings.streamerMode && settings.streamerMaskUrls
      ? value.replace(/https?:\/\/[^\s<>]+/gi, "[URL]")
      : value;
  const parts = splitMessageUrls(visibleText);
  return (
    <>
      {parts.map((part, i) =>
        part.type === "url" ? (
          <InlineUrl key={`url-${i}`} value={part.value} href={part.href} />
        ) : (
          segmentUnicodeEmoji(part.value).map((run, j) =>
            run.type === "emoji" ? (
              <span
                key={`${i}-${j}`}
                className="inline-block text-[1.15em] leading-none align-[-0.05em]"
              >
                {run.value}
              </span>
            ) : (
              <span key={`${i}-${j}`}>{run.value}</span>
            ),
          )
        ),
      )}
    </>
  );
}

/** Dark theme and green outgoing bubbles both need clear mention contrast. */
export const MENTION_COLOR = "#ffe08a";
const MENTION_ALL_COLOR = "#ffad75";

export function MentionSpan({
  seg,
  memberName,
  chatId,
}: {
  seg: Extract<DraftSegment, { type: "mention" }>;
  memberName?: string;
  chatId: string;
}) {
  const all = Boolean(seg.all);
  const openMemberProfile = useStore((s) => s.openMemberProfile);
  const profileName = useStore((s) =>
    seg.mid && (seg.mid === s.self.mid || seg.mid === "me")
      ? s.self.name
      : s.chats.find((c) => c.id === seg.mid)?.name,
  );
  const streamerSettings = useStore((s) => s.settings);
  const streamerMode = streamerSettings.streamerMode;
  const label = all
    ? "ALL"
    : memberDisplayName(mentionLabel(seg.value, false, memberName || profileName), streamerMode);
  const style = {
    background: all ? "rgba(255,173,117,0.16)" : "rgba(255,224,138,0.14)",
    color: all ? MENTION_ALL_COLOR : MENTION_COLOR,
  };
  if (!all && seg.mid) {
    return (
      <span
        role="button"
        tabIndex={0}
        aria-label={`@${label} のプロフィールを開く`}
        onClick={(event) => {
          event.stopPropagation();
          openMemberProfile(chatId, seg.mid!);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          openMemberProfile(chatId, seg.mid!);
        }}
        className="inline rounded-[0.25em] px-0.5 align-baseline font-semibold underline decoration-current/60 underline-offset-2 cursor-pointer hover:brightness-125 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2"
        style={style}
      >
        {uiText("@")}
        {label}
      </span>
    );
  }
  return (
    <span className="inline rounded-[0.25em] px-0.5 align-baseline font-semibold" style={style}>
      {uiText("@")}
      {label}
    </span>
  );
}

export function MentionImage({ seg }: { seg: Extract<DraftSegment, { type: "sticon" }> }) {
  return (
    <img
      src={seg.url}
      alt={seg.alt}
      className="inline-block h-[1.35em] w-[1.35em] align-[-0.2em]"
      loading="lazy"
      draggable={false}
    />
  );
}

export function Highlighted({
  text,
  query,
  regex = false,
  sticons,
  mentions,
  membersById,
  chatId,
}: {
  text: string;
  query?: string;
  regex?: boolean;
  sticons?: import("@/utils/lineSticon").SticonResource[];
  mentions?: import("@/utils/mention").MentionInfo[];
  membersById?: ReadonlyMap<string, NonNullable<Chat["members"]>[number]>;
  chatId: string;
}) {
  const segments: DraftSegment[] =
    (sticons && sticons.length > 0) || (mentions && mentions.length > 0)
      ? segmentTextWithMentions(text, sticons ?? [], mentions ?? [])
      : [{ type: "text", value: text }];

  const renderSegment = (seg: DraftSegment, i: number) => {
    if (seg.type === "sticon") return <MentionImage key={i} seg={seg} />;
    if (seg.type === "mention")
      return (
        <MentionSpan
          key={i}
          seg={seg}
          chatId={chatId}
          memberName={membersById?.get(seg.mid ?? "")?.name}
        />
      );
    return <TextRuns key={i} value={seg.value} />;
  };

  if (!query) {
    return <>{segments.map(renderSegment)}</>;
  }

  return (
    <>
      {segments.map((seg, i) => {
        if (seg.type === "sticon") return <MentionImage key={i} seg={seg} />;
        if (seg.type === "mention")
          return (
            <MentionSpan
              key={i}
              seg={seg}
              chatId={chatId}
              memberName={membersById?.get(seg.mid ?? "")?.name}
            />
          );
        const ranges: Array<{ start: number; end: number }> = [];
        if (regex) {
          try {
            const matcher = new RegExp(query, "gi");
            for (const match of seg.value.matchAll(matcher)) {
              if (match[0].length)
                ranges.push({ start: match.index!, end: match.index! + match[0].length });
              if (ranges.length >= 100) break;
            }
          } catch {
            /* invalid patterns are rejected by the search API */
          }
        } else {
          const source = seg.value.toLocaleLowerCase();
          const needle = query.toLocaleLowerCase();
          let start = 0;
          while (needle && ranges.length < 100) {
            const idx = source.indexOf(needle, start);
            if (idx < 0) break;
            ranges.push({ start: idx, end: idx + needle.length });
            start = idx + needle.length;
          }
        }
        if (!ranges.length) return <TextRuns key={i} value={seg.value} />;
        return (
          <span key={i}>
            {ranges.map((range, index) => (
              <span key={index}>
                <TextRuns
                  value={seg.value.slice(index === 0 ? 0 : ranges[index - 1]!.end, range.start)}
                />
                <mark className="rounded bg-amber-300 px-0.5 text-black ring-1 ring-amber-500/80 shadow-[0_0_0_1px_rgba(0,0,0,0.35)]">
                  {seg.value.slice(range.start, range.end)}
                </mark>
              </span>
            ))}
            <TextRuns value={seg.value.slice(ranges[ranges.length - 1]!.end)} />
          </span>
        );
      })}
    </>
  );
}

export function replySnippet(m: Message): string {
  if (m.messageState.startsWith("revoked")) {
    if (m.revokedSnapshot) return `取り消し済み: ${replySnippet(m.revokedSnapshot)}`;
    return "取り消し済みのメッセージ";
  }
  if (m.kind === "image") return "写真";
  if (m.kind === "video") return "動画";
  if (m.kind === "audio") return "音声";
  if (m.kind === "file") return m.file?.name || "ファイル";
  if (m.kind === "sticker") return "スタンプ";
  if (m.kind === "emoji") return "絵文字";
  if (m.kind === "flex" || m.kind === "rich") return m.altText || m.text || "カード";
  if (m.kind === "call") return "通話";
  if (m.kind === "system") return m.text || "システム";
  const t = (m.text ?? "").replace(/[￼�$]/g, "").trim();
  return t || "絵文字";
}
