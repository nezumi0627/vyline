/**
 * message-bubble/links.tsx — リンクプレビュー。message-bubble.tsx から移動（変更なし）。
 */

import { tr as uiText } from "@/i18n";
import { IconCheck, IconCopy, IconExternalLink } from "@/components/icons";
import { useEffect, useState } from "react";
import { type Message, useStore } from "@/lib/store";
import { api } from "@/api/client";
import { copyText } from "@/utils/clipboard";
import { previewUrlsForText } from "@/lib/messageUrls";

export function LinkPreviewCard({
  preview,
  accountId,
}: {
  preview: NonNullable<Message["linkPreview"]>;
  accountId: string | null;
}) {
  const [thumbnail, setThumbnail] = useState<string>();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | undefined;
    setThumbnail(undefined);
    if (preview.imageId && accountId) {
      void api.line
        .linkPreviewImage(accountId, preview.imageId)
        .then((blob) => {
          if (cancelled) return;
          objectUrl = URL.createObjectURL(blob);
          setThumbnail(objectUrl);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [accountId, preview.imageId]);
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(preview.url);
    if (
      (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") ||
      parsedUrl.username ||
      parsedUrl.password
    )
      return null;
  } catch {
    return null;
  }
  return (
    <div className="mt-2 flex w-full max-w-[360px] min-w-0 overflow-hidden rounded-lg border border-[var(--vy-border)] bg-[var(--vy-surface)] text-[var(--vy-text)] shadow-sm">
      <a
        href={parsedUrl.toString()}
        target="_blank"
        rel="noopener noreferrer"
        referrerPolicy="no-referrer"
        onClick={(event) => event.stopPropagation()}
        className="flex min-w-0 flex-1 items-center gap-2 p-2"
      >
        {thumbnail ? (
          <img
            src={thumbnail}
            alt={uiText("")}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="h-11 w-11 shrink-0 rounded-md object-cover"
          />
        ) : (
          <span
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-lg"
            style={{ background: "color-mix(in oklab, var(--vy-accent) 18%, var(--vy-surface))" }}
            aria-hidden
          >
            {preview.thumb || <IconExternalLink size={18} />}
          </span>
        )}
        <span className="min-w-0 flex-1 self-center leading-tight">
          <span className="block truncate text-xs font-semibold">
            {preview.title || preview.site || parsedUrl.hostname}
          </span>
          <span
            className="mt-1 block truncate text-[11px] font-medium text-[var(--vy-text)]"
            title={preview.url}
          >
            {preview.url}
          </span>
        </span>
      </a>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          void copyText(preview.url).then((ok) => {
            if (!ok) return;
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1400);
          });
        }}
        aria-label={copied ? "URLをコピーしました" : "URLをコピー"}
        title={copied ? "コピーしました" : "URLをコピー"}
        className="m-1 flex shrink-0 items-center gap-1 rounded-md bg-[var(--vy-surface-2)] px-2 text-[11px] font-medium text-[var(--vy-text)] transition-colors hover:text-[var(--vy-accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--vy-accent)]"
      >
        <span aria-hidden>{copied ? <IconCheck size={12} /> : <IconCopy size={12} />}</span>
        {copied ? "コピー済み" : "コピー"}
      </button>
    </div>
  );
}

export function InlineUrl({ value, href }: { value: string; href: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        referrerPolicy="no-referrer"
        onClick={(event) => event.stopPropagation()}
        className="break-all font-medium text-current underline decoration-current/70 underline-offset-2 hover:decoration-current"
      >
        {value}
      </a>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          void copyText(value).then((ok) => {
            if (ok) {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1400);
            }
          });
        }}
        aria-label={copied ? "URLをコピーしました" : "URLをコピー"}
        title={copied ? "コピーしました" : "URLをコピー"}
        className="mx-0.5 inline-flex items-center gap-0.5 align-middle rounded px-1 text-[0.75em] text-current hover:bg-[color-mix(in_oklab,currentColor_12%,transparent)]"
      >
        {copied ? (
          <IconCheck size={12} />
        ) : (
          <>
            <IconCopy size={12} /> コピー
          </>
        )}
      </button>
    </>
  );
}

export function MessageLinkPreviews({
  text,
  accountId,
  disabled,
  excludeUrl,
}: {
  text: string;
  accountId: string | null;
  disabled: boolean;
  excludeUrl?: string;
}) {
  const limit = useStore((state) => state.settings.linkPreviewLimit ?? 3);
  const urls = previewUrlsForText(text, limit).filter((url) => url !== excludeUrl);
  const [found, setFound] = useState<Record<string, NonNullable<Message["linkPreview"]>>>({});
  useEffect(() => {
    let cancelled = false;
    if (!accountId || disabled || urls.length === 0)
      return () => {
        cancelled = true;
      };
    void (async () => {
      for (const url of urls) {
        try {
          const result = await api.line.linkPreview(accountId, url);
          if (cancelled || useStore.getState().accountId !== accountId) return;
          if (result.ok && result.preview) {
            const metadata = result.preview;
            const preview: NonNullable<Message["linkPreview"]> = {
              url,
              title: metadata.title || new URL(url).hostname,
              description: metadata.description || "",
              site: metadata.site || new URL(url).hostname,
              ...(metadata.imageId ? { imageId: metadata.imageId } : {}),
            };
            setFound((previous) => ({ ...previous, [url]: preview }));
          }
        } catch {
          /* A missing preview never blocks the original URL. */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId, disabled, limit, text]);
  if (!accountId || disabled) return null;
  return (
    <>
      {urls.map((url) =>
        found[url] ? (
          <LinkPreviewCard key={url} preview={found[url]} accountId={accountId} />
        ) : null,
      )}
    </>
  );
}
