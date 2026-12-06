import type { Chat } from "@vyline/types";
import type { StoredChat, StoredMessage } from "../storage/chatStoreTypes.js";

export interface DesktopMessageRow {
  _chatId: unknown;
  _id: unknown;
  _from: unknown;
  _to: unknown;
  _createdTime: unknown;
  _text: unknown;
  _contentType: unknown;
  _contentMetadata: unknown;
  _chunks?: unknown;
}

export interface DesktopChatDescriptor {
  mid: string;
  name: string;
  kind: Chat["kind"];
}

const CONTENT_TYPES: Record<number, string> = {
  0: "NONE",
  1: "IMAGE",
  2: "VIDEO",
  3: "AUDIO",
  4: "HTML",
  5: "PDF",
  6: "CALL",
  7: "STICKER",
  8: "PRESENCE",
  9: "GIFT",
  10: "GROUPBOARD",
  11: "APPLINK",
  12: "LINK",
  13: "CONTACT",
  14: "FILE",
  15: "LOCATION",
  16: "POSTNOTIFICATION",
  17: "RICH",
  18: "CHATEVENT",
  22: "FLEX",
};

function parseContentMetadata(value: unknown): StoredMessage["contentMetadata"] {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const metadata: NonNullable<StoredMessage["contentMetadata"]> = {};
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === "string") metadata[key] = item;
      else if (typeof item === "number" || typeof item === "boolean") metadata[key] = String(item);
    }
    return Object.keys(metadata).length ? metadata : null;
  }
  if (typeof value !== "string" || value.length > 256_000) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const metadata: NonNullable<StoredMessage["contentMetadata"]> = {};
    for (const [key, item] of Object.entries(parsed)) {
      if (typeof item === "string") metadata[key] = item;
      else if (typeof item === "number" || typeof item === "boolean") metadata[key] = String(item);
    }
    return Object.keys(metadata).length ? metadata : null;
  } catch {
    return null;
  }
}

/** LINE Desktop stores Thrift binary chunks as JSON-compatible base64/Buffer values. */
export function parseDesktopMessageChunks(value: unknown): Buffer[] {
  let parsedValue = value;
  if (Buffer.isBuffer(parsedValue) || parsedValue instanceof Uint8Array) {
    if (parsedValue.byteLength > 2_000_000) return [];
    parsedValue = Buffer.from(parsedValue).toString("utf8");
  }
  if (typeof parsedValue === "string") {
    if (parsedValue.length > 2_000_000) return [];
    try {
      parsedValue = JSON.parse(parsedValue);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsedValue) || parsedValue.length > 32) return [];

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const append = (source: Uint8Array | number[]): boolean => {
    if (totalBytes + source.length > 2_000_000) {
      for (const stored of chunks) stored.fill(0);
      return false;
    }
    totalBytes += source.length;
    chunks.push(Buffer.from(source));
    return true;
  };
  for (const item of parsedValue) {
    if (Buffer.isBuffer(item)) {
      if (!append(item)) return [];
      continue;
    }
    if (item instanceof Uint8Array) {
      if (!append(item)) return [];
      continue;
    }
    if (
      Array.isArray(item) &&
      item.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
    ) {
      if (!append(item)) return [];
      continue;
    }
    if (item && typeof item === "object" && "data" in item) {
      const data = (item as { data?: unknown }).data;
      if (
        Array.isArray(data) &&
        data.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
      ) {
        if (!append(data)) return [];
        continue;
      }
    }
    if (typeof item === "string") {
      const base64 = item.replace(/-/g, "+").replace(/_/g, "/");
      const decoded = Buffer.from(base64, "base64");
      if (
        decoded.length > 0 &&
        decoded.toString("base64").replace(/=+$/, "") === base64.replace(/=+$/, "")
      ) {
        if (!append(decoded)) {
          decoded.fill(0);
          return [];
        }
        decoded.fill(0);
        continue;
      }
    }
    for (const chunk of chunks) chunk.fill(0);
    return [];
  }
  return chunks;
}

export function mapDesktopMessageRow(
  row: DesktopMessageRow,
  myMid: string,
  savedAt: string,
): StoredMessage | null {
  const chatMid = typeof row._chatId === "string" ? row._chatId.trim() : "";
  const id = typeof row._id === "string" || typeof row._id === "number" ? String(row._id) : "";
  const from = typeof row._from === "string" && row._from ? row._from : myMid;
  const createdTime = Number(row._createdTime);
  const contentTypeNumber = Number(row._contentType);
  if (!chatMid || !id || !Number.isSafeInteger(createdTime) || createdTime < 0) return null;

  const isMyMessage = from === myMid;
  const sourceTo = typeof row._to === "string" && row._to ? row._to : null;
  const to =
    sourceTo ??
    (chatMid.startsWith("c") || chatMid.startsWith("r") || isMyMessage ? chatMid : myMid);
  const contentMetadata = parseContentMetadata(row._contentMetadata);
  const chunks = parseDesktopMessageChunks(row._chunks);
  const hasEncryptedChunks = chunks.length > 0;
  for (const chunk of chunks) chunk.fill(0);
  const contentType = CONTENT_TYPES[contentTypeNumber] ?? String(row._contentType ?? "UNKNOWN");
  const unresolvedE2EE =
    hasEncryptedChunks &&
    (contentType === "NONE" || contentType === "0") &&
    !(typeof row._text === "string" && row._text.trim());

  return {
    id,
    chatMid,
    from,
    to,
    text: unresolvedE2EE ? null : typeof row._text === "string" ? row._text : null,
    contentType: unresolvedE2EE ? "E2EE_UNAVAILABLE" : contentType,
    createdTime,
    isMyMessage,
    ...(contentMetadata !== undefined ? { contentMetadata } : {}),
    savedAt,
  };
}

export function mergeRestoredDesktopChat(
  existing: Chat | undefined,
  source: DesktopChatDescriptor,
  latest: Pick<StoredMessage, "id" | "createdTime" | "text" | "contentType">,
  updatedAt: string,
): StoredChat {
  const existingTime = existing?.lastMessageTime ?? 0;
  const sourceNameIsFallback = !source.name || source.name === source.mid;
  const existingNameIsFallback = !existing?.name || existing.name === existing.mid;
  const currentPreview = existing?.lastMessagePreview?.trim() ?? "";
  const repairsSameLatestPreview =
    existing?.lastMessageId === latest.id &&
    (!currentPreview || /^\[(?:NONE|E2EE_UNAVAILABLE)\]$/i.test(currentPreview));
  const useSourceLatest = latest.createdTime > existingTime || repairsSameLatestPreview;
  return {
    mid: source.mid,
    name:
      existing && !existingNameIsFallback
        ? existing.name
        : sourceNameIsFallback
          ? (existing?.name ?? source.mid)
          : source.name,
    kind: existing?.kind && existing.kind !== "unknown" ? existing.kind : source.kind,
    hasMessages: true,
    lastMessageTime: Math.max(existingTime, latest.createdTime),
    lastMessageId: useSourceLatest ? latest.id : (existing?.lastMessageId ?? latest.id),
    ...(useSourceLatest
      ? { lastMessagePreview: latest.text || `[${latest.contentType}]` }
      : existing?.lastMessagePreview !== undefined
        ? { lastMessagePreview: existing.lastMessagePreview }
        : {}),
    ...(existing?.thumbnailUrl !== undefined ? { thumbnailUrl: existing.thumbnailUrl } : {}),
    ...(existing?.unreadCount !== undefined ? { unreadCount: existing.unreadCount } : {}),
    ...(existing?.isOfficial !== undefined ? { isOfficial: existing.isOfficial } : {}),
    restoredHistory: true,
    updatedAt,
  };
}
