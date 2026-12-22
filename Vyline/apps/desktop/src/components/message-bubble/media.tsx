/**
 * message-bubble/media.tsx — 画像・動画・音声バブルとスポイラー表示。message-bubble.tsx から移動（変更なし）。
 */

import { tr as uiText } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { IconPlay } from "@/components/icons";
import { hideBrokenMedia } from "@/utils/lineMedia";

export function SpoilerMedia({ src, alt, video }: { src: string; alt: string; video?: boolean }) {
  const [revealed, setRevealed] = useState(false);
  if (revealed) {
    if (video) return <VideoPlayer src={src.replace(/preview=1/, "preview=0")} />;
    return (
      <img
        src={src}
        alt={alt}
        onError={hideBrokenMedia}
        className={cn("max-h-[360px] max-w-[240px] object-contain", video && "hidden")}
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => setRevealed(true)}
      className="flex h-40 w-[240px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--vy-border)] bg-[var(--vy-surface-2)] text-[var(--vy-text-dim)]"
      aria-label={uiText("メディアを表示")}
    >
      <span className="text-2xl">{uiText("👁")}</span>
      <span className="text-xs">{uiText("画像を表示（配信者モード）")}</span>
    </button>
  );
}

export function VideoPlayer({ src }: { src: string }) {
  return (
    <video
      src={src}
      controls
      playsInline
      preload="metadata"
      aria-label={uiText("動画を再生")}
      className="h-auto w-[260px] max-w-full rounded-xl object-cover"
    />
  );
}

export function AudioBubble({ src, seconds }: { src: string; seconds?: number }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(seconds ?? 0);
  const [current, setCurrent] = useState(0);
  const [error, setError] = useState(false);

  useEffect(() => {
    setPlaying(false);
    setCurrent(0);
    setError(false);
    if (seconds != null) setDuration(seconds);
  }, [src, seconds]);

  const toggle = () => {
    const el = audioRef.current;
    if (!el || error) return;
    if (playing) el.pause();
    else void el.play().catch(() => setError(true));
  };

  const progress = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;

  return (
    <div className="flex min-w-[220px] max-w-[280px] items-center gap-3 py-1">
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        className="hidden"
        onLoadedMetadata={() => {
          const d = audioRef.current?.duration;
          if (d != null && Number.isFinite(d) && d > 0) setDuration(Math.round(d));
        }}
        onTimeUpdate={() => setCurrent(audioRef.current?.currentTime ?? 0)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setCurrent(0);
        }}
        onError={() => setError(true)}
      />
      <button
        type="button"
        onClick={toggle}
        disabled={error}
        aria-label={playing ? "音声を一時停止" : "音声を再生"}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--vy-accent-contrast)] transition-transform hover:scale-105 disabled:opacity-40"
        style={{ background: "var(--vy-accent)" }}
      >
        {playing ? (
          <span className="flex gap-0.5" aria-hidden>
            <span className="h-3.5 w-1 rounded-sm bg-current" />
            <span className="h-3.5 w-1 rounded-sm bg-current" />
          </span>
        ) : (
          <IconPlay size={16} />
        )}
      </button>
      <div className="min-w-0 flex-1">
        <div className="relative h-1.5 overflow-hidden rounded-full bg-[color-mix(in_oklab,var(--vy-text)_15%,transparent)]">
          <span
            className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-100"
            style={{ width: `${progress}%`, background: "var(--vy-accent)" }}
          />
        </div>
        <div className="mt-1.5 flex items-end gap-0.5 opacity-70" aria-hidden>
          {[6, 12, 8, 16, 10, 14, 7, 13, 9, 15, 6, 11, 8, 14].map((h, i) => (
            <span
              key={i}
              className="w-0.5 rounded-full bg-current"
              style={{
                height: h,
                opacity: playing && i / 14 <= progress / 100 ? 1 : 0.45,
              }}
            />
          ))}
        </div>
        <p className="mt-1 text-[11px] tabular-nums opacity-80">
          {error
            ? "再生できません"
            : `${formatAudioTime(current)} / ${formatAudioTime(duration || seconds || 0)}`}
        </p>
      </div>
    </div>
  );
}

export function formatAudioTime(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, "0")}`;
}

/** スタンプ URL（/api/cdn/line?u=...android/sticker.png）→ アニメ版 URL */
export function stickerAnimationUrl(url?: string): string {
  if (!url) return "";
  let u = decodeURIComponent(url);
  u = u.replace(/\/sticker\.png$/, "/sticker_animation.png").replace(/\/android\//, "/ANDROID/");
  if (u.startsWith("http")) u = `/api/cdn/line?u=${encodeURIComponent(u)}`;
  return u;
}

export function isStickerImageSrc(src?: string): boolean {
  return Boolean(
    src &&
      (src.startsWith("http") ||
        src.startsWith("/api/") ||
        src.startsWith("/demo/") ||
        src.startsWith("data:")),
  );
}
