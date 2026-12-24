/**
 * utils/format.ts — 表示用フォーマット
 */

import { normalizeContentType, type MessageContentMeta } from "@vyline/types";

const STICKER_TYPES = new Set(["STICKER", "7", "STICKER_IMAGE"]);
const SYSTEM_TYPES = new Set(["CHATEVENT", "SERVICE", "INFO", "POSTNOTIFICATION", "16"]);

/** Date を UTC の YYYY-MM-DD にする（toISOString ベース） */
export function formatDateYYYYMMDD(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function isStickerContent(contentType: string): boolean {
  return STICKER_TYPES.has(contentType) || contentType.toUpperCase().includes("STICKER");
}

export function isCallContent(contentType: string): boolean {
  const u = contentType.toUpperCase();
  return (
    u === "CALL" ||
    u === "6" ||
    u === "GROUPCALL" ||
    (u.includes("CALL") && !u.includes("CALLBACK"))
  );
}

export function isImageContent(contentType: string): boolean {
  const u = contentType.toUpperCase();
  return u === "IMAGE" || u === "1";
}

export function isVideoContent(contentType: string): boolean {
  const u = contentType.toUpperCase();
  return u === "VIDEO" || u === "2";
}

export function isAudioContent(contentType: string): boolean {
  const u = contentType.toUpperCase();
  return u === "AUDIO" || u === "3";
}

export function isFileContent(contentType: string): boolean {
  const u = contentType.toUpperCase();
  return u === "FILE" || u === "14";
}

export function isContactContent(contentType: string): boolean {
  const u = contentType.toUpperCase();
  return u === "CONTACT" || u === "13";
}

export function isLocationContent(contentType: string): boolean {
  const u = contentType.toUpperCase();
  return u === "LOCATION" || u === "15";
}

export function isSystemLikeContent(contentType: string): boolean {
  const u = contentType.toUpperCase();
  if (
    u === "VIDEO" ||
    u === "AUDIO" ||
    u === "IMAGE" ||
    u === "FILE" ||
    u === "CONTACT" ||
    u === "FLEX" ||
    u === "RICH" ||
    u === "CALL" ||
    u === "GROUPCALL" ||
    u === "1" ||
    u === "2" ||
    u === "3" ||
    u === "6" ||
    u === "13" ||
    u === "14" ||
    u === "17" ||
    u === "22"
  ) {
    return false;
  }
  return SYSTEM_TYPES.has(contentType) || u.includes("CHATEVENT") || u === "SERVICE";
}

export function systemEventLabel(contentType: string, meta?: MessageContentMeta | null): string {
  const u = contentType.toUpperCase();
  if (meta?.eventType) return meta.eventType;
  if (u.includes("VIDEO") && u.includes("CALL")) return "ビデオ通話";
  if (u.includes("GROUP")) return "グループ通話イベント";
  if (u.includes("CALL") || contentType === "6") return "通話イベント";
  if (u.includes("EVENT") || u === "SERVICE") return "チャットイベント";
  return contentTypeLabel(contentType);
}

/** contentType を人間が読める文字列に変換 */
export function contentTypeLabel(contentType: string): string {
  switch (normalizeContentType(contentType)) {
    case "UNSENT":
      return "取り消し";
    case "NONE":
      return "(空メッセージ)";
    case "E2EE_UNAVAILABLE":
      return "メッセージを表示できません";
    case "POSTNOTIFICATION":
      return "通知";
    case "IMAGE":
      return "写真";
    case "VIDEO":
      return "動画";
    case "AUDIO":
      return "音声";
    case "STICKER":
      return "スタンプ";
    case "CALL":
      return "通話";
    case "CONTACT":
      return "連絡先";
    case "FILE":
      return "ファイル";
    case "LOCATION":
      return "位置情報";
    case "RICH":
      return "リッチメッセージ";
    case "FLEX":
      return "Flexメッセージ";
    default:
      return `(${contentType})`;
  }
}
