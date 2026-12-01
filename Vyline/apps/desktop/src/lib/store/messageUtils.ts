/**
 * メッセージ整形・プレビュー・オブジェクト URL 管理などの純粋ヘルパー。
 */

import {
  COMBO_EDITOR_SIZE,
  COMBO_ITEM_MAX_SIZE,
  COMBO_ITEM_MIN_SIZE,
  renderCombinationStickerPreview,
  setCombinationStickerPreview,
  type CombinationStickerPlacement,
} from "../../utils/combinationStickers.js";
import { lineStickerUrl } from "../../utils/lineMedia.js";
import { callPreviewLabel } from "../callPreview.js";
import type { ContactInfo } from "../mappers.js";
import type { Chat, Message, MessageSnapshot } from "../store-types.js";
import { refreshDebounce } from "./runtime.js";
import type { Message as LineMessage } from "@vyline/types";

export function createPendingMessageId(kind = ""): string {
  const unique =
    globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `pending_${kind ? `${kind}_` : ""}${unique}`;
}

export function scheduleMessageRefresh(
  accountId: string,
  chatId: string,
  isAccountActive: () => boolean,
  refresh: () => void,
): void {
  const key = JSON.stringify([accountId, chatId]);
  const previous = refreshDebounce.get(key);
  if (previous) clearTimeout(previous);
  const timer = setTimeout(() => {
    if (refreshDebounce.get(key) !== timer) return;
    refreshDebounce.delete(key);
    if (isAccountActive()) refresh();
  }, 800);
  refreshDebounce.set(key, timer);
}

export function buildContactCache(chats: Chat[]): Map<string, ContactInfo> {
  const contactCache = new Map<string, ContactInfo>();
  for (const c of chats) {
    contactCache.set(c.id, { name: c.name, thumbnailUrl: c.avatarUrl });
    for (const m of c.members ?? []) {
      contactCache.set(m.id, { name: m.name, thumbnailUrl: m.avatarUrl });
    }
  }
  return contactCache;
}

export function snapshotFromMessage(m: Message): MessageSnapshot {
  const { history: _history, revokedSnapshot: _revokedSnapshot, ...snapshot } = m;
  return snapshot;
}

export function sendFailureStatus(result: { deliveryStatus?: string }): Message["status"] {
  if (result.deliveryStatus === "unknown") return "uncertain";
  if (result.deliveryStatus === "restricted") return "restricted";
  if (result.deliveryStatus === "rejected") return "rejected";
  return "failed";
}

export function isDataUrl(value?: string): boolean {
  return typeof value === "string" && value.startsWith("data:");
}

export function revokeObjectUrl(value?: string): void {
  if (typeof value === "string" && value.startsWith("blob:")) URL.revokeObjectURL(value);
}

export function revokeMessageObjectUrls(messages: Message[]): void {
  for (const message of messages) {
    revokeObjectUrl(message.imageSrc);
    revokeObjectUrl(message.audioSrc);
  }
}

export function mergePreservingComboStickerPreview(existing: Message, incoming: Message): Message {
  if (existing.kind !== "sticker" || incoming.kind !== "sticker") return incoming;
  if (!isDataUrl(existing.sticker)) return incoming;
  if (isDataUrl(incoming.sticker)) return incoming;
  // ローカル合成プレビューはサーバ再取得結果（🧩 や無効 URL）より常に優先
  return {
    ...incoming,
    sticker: existing.sticker,
  };
}

export function combinationPlacementsFromItems(
  items: Array<{ packageId: string; stickerId: string; x?: number; y?: number; size?: number }>,
): CombinationStickerPlacement[] {
  return items.map((item, index) => {
    const size = Math.round(
      Math.max(
        COMBO_ITEM_MIN_SIZE,
        Math.min(COMBO_ITEM_MAX_SIZE, item.size ?? COMBO_ITEM_MAX_SIZE / 2),
      ),
    );
    const fallback = Math.max(
      0,
      COMBO_EDITOR_SIZE / 2 - size / 2 + (index % 3) * 16 + Math.floor(index / 3) * 16,
    );
    return {
      packageId: item.packageId,
      stickerId: item.stickerId,
      url: lineStickerUrl(item.stickerId),
      name: item.stickerId,
      x: item.x ?? fallback,
      y: item.y ?? fallback,
      size,
    };
  });
}

/** 送信済みコンビネーションのローカル合成プレビューを CSSTKID とメッセージIDの両方に保存 */
export async function persistCombinationStickerPreview(
  accountId: string,
  message: LineMessage | null,
  placements: CombinationStickerPlacement[],
): Promise<string | null> {
  if (!message) return null;
  try {
    const dataUrl = await renderCombinationStickerPreview(placements);
    if (!dataUrl) return null;
    const meta = (message.contentMetadata ?? null) as Record<string, unknown> | null;
    const comboId =
      typeof meta?.CSSTKID === "string" && meta.CSSTKID.trim() ? meta.CSSTKID.trim() : null;
    if (comboId) setCombinationStickerPreview(accountId, comboId, dataUrl);
    const messageId = message.id != null ? String(message.id) : "";
    if (messageId && messageId !== comboId) {
      setCombinationStickerPreview(accountId, messageId, dataUrl);
    }
    return dataUrl;
  } catch {
    return null;
  }
}

export function messagePreview(m: Message): string {
  if (m.messageState.startsWith("revoked")) {
    if (m.revokedSnapshot) return `取り消し済み: ${messagePreview(m.revokedSnapshot)}`;
    const last = m.history
      ? [...m.history].reverse().find((h) => h.state === "normal" || h.state === "edited")
      : undefined;
    if (last?.text) return `取り消し済み: ${last.text}`;
    return "取り消し済みのメッセージ";
  }
  switch (m.kind) {
    case "sticker":
      return m.altText || "スタンプ";
    case "image":
      return "写真";
    case "video":
      return "動画";
    case "audio":
      return "音声";
    case "flex":
    case "rich":
      return m.altText || m.text || (m.kind === "flex" ? "Flexメッセージ" : "リッチメッセージ");
    case "call":
      return callPreviewLabel(m.callMeta);
    case "emoji":
      return "絵文字";
    case "system":
      return m.text || "通知";
    default: {
      const t = m.text ?? "";
      const stripped = t.replace(/[￼�$]/g, "");
      if (t && !stripped) return "絵文字";
      return stripped.slice(0, 100) || "";
    }
  }
}
export function initial(name: string): string {
  const t = (name || "?").trim();
  return t ? t.charAt(0).toUpperCase() : "?";
}
