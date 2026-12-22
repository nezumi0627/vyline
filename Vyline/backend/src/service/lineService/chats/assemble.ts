/**
 * chats/assemble.ts — fetchChatsInner フェーズ F: MessageBox → Chat の組み立て（末尾の未送信分を含む）。
 */

import { pictureStatusToUrl } from "../contacts.js";

import type { Chat } from "@vyline/types";
import type { AssembleChatsArgs } from "./types.js";
import { chatFromMessageBox, detectChatKind, reconcileChatUnreadWithLocalRead } from "./helpers.js";

export function assembleChats(args: AssembleChatsArgs): {
  result: Chat[];
  boxById: Map<string, any>;
} {
  const {
    messageBoxes,
    groupByMid,
    userByMid,
    joinedChatsFetchFailed,
    selfMid,
    storedChatsByMid,
    cacheMeta,
    storedIncomingIds,
    historyIncomingIds,
    joinedChats,
    users,
  } = args;
  const activeBoxIds = new Set(messageBoxes.map((b: { id: string }) => b.id));
  const boxById = new Map(messageBoxes.map((b: { id: string }) => [b.id, b]));
  const seen = new Set<string>();
  const result: Chat[] = [];
  const isNewerMessageId = (candidate: string, current: string) => {
    try {
      return BigInt(candidate) > BigInt(current);
    } catch {
      return false;
    }
  };

  // Desktop 準拠: getMessageBoxes の返却順 = 最新メッセージ順（再ソートしない）
  for (const box of messageBoxes) {
    const chat = chatFromMessageBox(
      box,
      groupByMid,
      userByMid,
      !joinedChatsFetchFailed,
      selfMid,
      storedChatsByMid,
    );
    const incomingId = storedIncomingIds[chat.mid] ?? historyIncomingIds.get(chat.mid);
    if (
      incomingId &&
      (!chat.lastIncomingMessageId || isNewerMessageId(incomingId, chat.lastIncomingMessageId))
    ) {
      chat.lastIncomingMessageId = incomingId;
    }
    const reconciled = reconcileChatUnreadWithLocalRead(
      chat,
      cacheMeta.localReadUpTo?.[chat.mid]?.messageId,
    );
    seen.add(reconciled.mid);
    result.push(reconciled);
  }

  // メッセージ未送信のグループは末尾（時刻 0 → 名前順）
  const tail: Chat[] = [];
  for (const chat of joinedChats) {
    if (seen.has(chat.mid)) continue;
    const raw = (chat as unknown as { raw?: Record<string, unknown> }).raw ?? {};
    const ps = String(raw.pictureStatus ?? raw.picturePath ?? "");
    tail.push({
      mid: chat.mid,
      name: chat.name || storedChatsByMid.get(chat.mid)?.name || "",
      hasMessages: activeBoxIds.has(chat.mid),
      kind: detectChatKind(chat.mid),
      lastMessageTime: 0,
      lastMessagePreview: "",
      thumbnailUrl:
        pictureStatusToUrl(ps) ??
        (chat.name ? "" : (storedChatsByMid.get(chat.mid)?.thumbnailUrl ?? "")),
      ...(typeof raw.notificationDisabled === "boolean"
        ? { notificationDisabled: raw.notificationDisabled }
        : {}),
      ...(typeof (raw.extra as { groupExtra?: { preventedJoinByTicket?: unknown } } | undefined)
        ?.groupExtra?.preventedJoinByTicket === "boolean"
        ? {
            preventedJoinByTicket: (raw.extra as { groupExtra: { preventedJoinByTicket: boolean } })
              .groupExtra.preventedJoinByTicket,
          }
        : {}),
    });
    seen.add(chat.mid);
  }

  // 友だちでトーク未開始も末尾
  for (const user of users) {
    const mid = user.mid;
    if (!mid || seen.has(mid)) continue;
    const profile = userByMid.get(mid)!;
    tail.push({
      mid,
      name: profile.displayName,
      hasMessages: activeBoxIds.has(mid),
      kind: "direct",
      lastMessageTime: 0,
      lastMessagePreview: "",
      thumbnailUrl: profile.thumbnailUrl,
    });
    seen.add(mid);
  }

  tail.sort((a, b) => a.name.localeCompare(b.name, "ja"));
  result.push(...tail);
  return { result, boxById };
}
