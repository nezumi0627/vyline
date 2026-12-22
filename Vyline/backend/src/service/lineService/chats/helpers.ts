/**
 * chats/helpers.ts — チャット変換・キャッシュ適用の小物ヘルパー。
 * chats.ts から移動（挙動変更なし）。
 */

import type { Chat } from "@vyline/types";
import { normalizeContentType } from "@vyline/types";
import { AuthService } from "../../../auth/mod.js";
import { getClient } from "../../../line/clientManager.js";
import { vylineGetChatCacheEntries } from "../../../storage/vylineCache.js";
import {
  callPreviewLabel,
  reconcileStoredUnreadWithReadPosition,
} from "../../../storage/chatStore.js";
import { log, resolveMyMid } from "../runtime.js";
import { fetchContactProfile, fetchContactsBatch, pictureStatusToUrl } from "../contacts.js";

export function detectChatKind(mid: string): Chat["kind"] {
  if (mid.startsWith("c")) return "group";
  if (mid.startsWith("r")) return "room";
  if (mid.startsWith("u")) return "direct";
  return "unknown";
}
/** Keepメモ: 自分自身（mid === myMid）の直接トークに isSelf を立てる */
export async function markSelfChats(accountId: string, chats: Chat[]): Promise<Chat[]> {
  const client = getClient(accountId);
  if (!client) return chats;
  try {
    const myMid = await resolveMyMid(client, accountId);
    if (!myMid) return chats;
    let changed = false;
    const out = chats.map((c) => {
      if (c.kind === "direct" && c.mid === myMid && !c.isSelf) {
        changed = true;
        return { ...c, isSelf: true };
      }
      return c;
    });
    return changed ? out : chats;
  } catch (err) {
    log.debug({ accountId, err }, "markSelfChats failed — skipping");
    return chats;
  }
}
/**
 * チャット一覧の mid を VylineCache で即解決し、不足分を裏でバッチ取得。
 */
export async function applyVylineCacheToChats(accountId: string, chats: Chat[]): Promise<Chat[]> {
  // Refresh token before making cache operations to ensure it's valid
  await AuthService.tryRefreshToken(accountId);

  const { profiles: profileMap, groups: groupMap } = await vylineGetChatCacheEntries(
    accountId,
    chats.map((chat) => chat.mid),
  );
  const resolved: Chat[] = chats.map((c) => {
    const cachedProfile = c.kind === "direct" ? profileMap.get(c.mid) : undefined;
    const cachedGroup = c.kind === "direct" ? undefined : groupMap.get(c.mid);
    const cachedName = cachedProfile?.displayName ?? cachedGroup?.name;
    const cachedThumbnail = cachedProfile?.thumbnailUrl ?? cachedGroup?.thumbnailUrl;
    const nameLooksMid = !c.name || /^[ucr][0-9a-f]{32}$/i.test(c.name) || c.name === "(No Name)";
    const next: Chat = {
      ...c,
      name: nameLooksMid ? (cachedName ?? c.name) : c.name,
    };
    if (!c.thumbnailUrl && cachedThumbnail) next.thumbnailUrl = cachedThumbnail;
    if (cachedProfile) {
      if (cachedProfile.statusMessage) next.statusMessage = cachedProfile.statusMessage;
      if (cachedProfile.backgroundUrl) next.backgroundUrl = cachedProfile.backgroundUrl;
    }
    return next;
  });

  const needWarm = resolved
    .filter((c) => {
      const badName = !c.name || /^[ucr][0-9a-f]{32}$/i.test(c.name) || c.name === "(No Name)";
      return badName || !c.thumbnailUrl;
    })
    .map((c) => c.mid)
    .slice(0, 120);

  if (needWarm.length > 0) {
    void (async () => {
      try {
        const users = needWarm.filter((m) => m.startsWith("u"));
        const groups = needWarm.filter((m) => m.startsWith("c") || m.startsWith("r"));
        if (users.length) await fetchContactsBatch(accountId, users);
        // グループは getChat が重い＆退出済みで失敗しやすいので少数だけ温める
        for (const g of groups.slice(0, 8)) {
          try {
            await fetchContactProfile(accountId, g);
          } catch {
            /* skip */
          }
        }
      } catch (err) {
        log.debug({ accountId, err }, "VylineCache warm failed");
      }
    })();
  }

  return resolved;
}
export function previewFromBoxMessage(msg: any | undefined): string {
  if (!msg) return "";
  const meta = (msg.contentMetadata ?? null) as Record<string, unknown> | null;
  const alt = meta && typeof meta.ALT_TEXT === "string" ? meta.ALT_TEXT.trim() : "";
  if (alt) return alt.length > 60 ? `${alt.slice(0, 60)}…` : alt;
  if (String(msg.contentType ?? "") === "CALL" || String(msg.contentType ?? "") === "6") {
    return callPreviewLabel(meta);
  }
  const text = typeof msg.text === "string" ? msg.text.trim() : "";
  // LINE 絵文字（sticon）のみの本文はプレースホルダ文字のまま出さず「絵文字」と表示
  const stripped = text.replace(/[￼�$]/g, "");
  if (text && stripped) return text.length > 60 ? `${text.slice(0, 60)}…` : text;
  if (text && !stripped) return "絵文字";
  const ct = normalizeContentType(msg.contentType ?? "NONE");
  const hasChunks = Array.isArray(msg.chunks) && msg.chunks.length > 0;
  switch (ct) {
    case "IMAGE":
      return "写真";
    case "VIDEO":
      return "動画";
    case "AUDIO":
      return "音声";
    case "STICKER":
      return "スタンプ";
    case "FILE":
      return "ファイル";
    case "LOCATION":
      return "位置情報";
    case "CALL":
      return "通話";
    case "CONTACT":
      return "連絡先";
    case "RICH":
      return "リッチメッセージ";
    case "FLEX":
      return "Flexメッセージ";
    case "E2EE_UNAVAILABLE":
      return "メッセージを表示できません";
    case "NONE":
      return hasChunks ? "暗号化メッセージ" : "(空メッセージ)";
    case "UNSENT":
      return "取り消し";
    case "POSTNOTIFICATION":
      return "通知";
    default:
      return hasChunks ? "暗号化メッセージ" : ct ? `(${ct})` : "";
  }
}
export function boxMeta(
  box: any | undefined,
  selfMid?: string,
): {
  lastMessageTime: number;
  lastMessagePreview: string;
  lastMessageId?: string;
  lastIncomingMessageId?: string;
  unreadCount?: number;
} {
  if (!box) return { lastMessageTime: 0, lastMessagePreview: "" };
  const lastMessages: any[] = Array.isArray(box.lastMessages) ? box.lastMessages : [];
  // Desktop LINE は退出・参加などのイベント（CHATEVENT）を一覧の最終メッセージに使わない。
  // その前の通常メッセージを使い、通常メッセージが無ければプレビューも時刻も出さない。
  const isChatEvent = (m: any) =>
    String(m?.contentType) === "CHATEVENT" || String(m?.contentType) === "18";
  const last = lastMessages.find((m) => !isChatEvent(m));
  const lastIncoming = selfMid
    ? lastMessages.find((m) => !isChatEvent(m) && m?.from && String(m.from) !== selfMid)
    : undefined;
  const skippedEvent = lastMessages.length > 0 && isChatEvent(lastMessages[0]);
  const msgTime = last?.deliveredTime ?? last?.createdTime;
  const fromMsg = msgTime != null ? Number(msgTime) : 0;
  const fromBox = skippedEvent ? 0 : Number(box.lastDeliveredMessageId?.deliveredTime ?? 0n);
  const boxId = skippedEvent ? last?.id : box.lastDeliveredMessageId?.messageId;
  const meta: {
    lastMessageTime: number;
    lastMessagePreview: string;
    lastMessageId?: string;
    lastIncomingMessageId?: string;
    unreadCount?: number;
  } = {
    lastMessageTime: Math.max(fromMsg, fromBox),
    lastMessagePreview: previewFromBoxMessage(last),
  };
  if (boxId != null) meta.lastMessageId = String(boxId);
  if (lastIncoming?.id != null) meta.lastIncomingMessageId = String(lastIncoming.id);
  if (box.unreadCount != null) {
    meta.unreadCount =
      typeof box.unreadCount === "number" ? box.unreadCount : Number(box.unreadCount);
  }
  return meta;
}
/** 古いMessageBoxが返す未読数を、保存済みの既読位置より先へ復活させない。 */
export function reconcileChatUnreadWithLocalRead(chat: Chat, readUpTo?: string): Chat {
  return reconcileStoredUnreadWithReadPosition(chat, readUpTo);
}
export function chatFromMessageBox(
  box: any,
  groupByMid: Map<
    string,
    { mid: string; name: string; raw?: Record<string, unknown>; detailMissing?: boolean }
  >,
  userByMid: Map<
    string,
    {
      mid: string;
      displayName: string;
      thumbnailUrl: string;
      userType?: number;
      statusMessage?: string;
    }
  >,
  joinedChatsKnown = true,
  selfMid?: string,
  storedByMid?: Map<string, { mid: string; name: string; thumbnailUrl?: string }>,
): Chat {
  const mid = String(box.id);
  const meta = boxMeta(box, selfMid);
  const kind = detectChatKind(mid);

  if (kind === "group" || kind === "room") {
    const group = groupByMid.get(mid);
    // joinedChats の取得自体が失敗した場合は「退出済み」と誤判定しない。
    const left = joinedChatsKnown ? !group : false;
    const raw = group?.raw ?? {};
    const ps = String(raw.pictureStatus ?? raw.picturePath ?? "");
    const chat: Chat = {
      mid,
      name: group?.name ?? storedByMid?.get(mid)?.name ?? mid,
      hasMessages: true,
      kind,
      lastMessageTime: meta.lastMessageTime,
      lastMessagePreview: meta.lastMessagePreview,
      thumbnailUrl:
        pictureStatusToUrl(ps) ??
        (!group || group.detailMissing ? (storedByMid?.get(mid)?.thumbnailUrl ?? "") : ""),
      left,
    };
    if (typeof raw.notificationDisabled === "boolean") {
      chat.notificationDisabled = raw.notificationDisabled;
    }
    const groupExtra = (
      raw.extra as { groupExtra?: { preventedJoinByTicket?: unknown } } | undefined
    )?.groupExtra;
    if (typeof groupExtra?.preventedJoinByTicket === "boolean") {
      chat.preventedJoinByTicket = groupExtra.preventedJoinByTicket;
    }
    if (meta.lastMessageId) chat.lastMessageId = meta.lastMessageId;
    if (meta.lastIncomingMessageId) chat.lastIncomingMessageId = meta.lastIncomingMessageId;
    if (meta.unreadCount != null) chat.unreadCount = meta.unreadCount;
    return chat;
  }

  const user = userByMid.get(mid);
  const chat: Chat = {
    mid,
    name: user?.displayName ?? mid,
    hasMessages: true,
    kind: kind === "direct" ? "direct" : "unknown",
    lastMessageTime: meta.lastMessageTime,
    lastMessagePreview: meta.lastMessagePreview,
    thumbnailUrl: user ? user.thumbnailUrl : (storedByMid?.get(mid)?.thumbnailUrl ?? ""),
  };
  if (user?.userType === 2) chat.isOfficial = true;
  if (user?.statusMessage && kind === "direct") chat.statusMessage = user.statusMessage;
  if (meta.lastMessageId) chat.lastMessageId = meta.lastMessageId;
  if (meta.lastIncomingMessageId) chat.lastIncomingMessageId = meta.lastIncomingMessageId;
  if (meta.unreadCount != null) chat.unreadCount = meta.unreadCount;
  return chat;
}
