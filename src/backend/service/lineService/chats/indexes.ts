/**
 * chats/indexes.ts — fetchChatsInner フェーズ D/E: グループ・ユーザー索引の構築。
 */

import { vylinePutGroup } from "../../../storage/vylineCache.js";
import { pictureStatusToUrl, userTypeToNum } from "../contacts.js";

import type { Chat } from "@vyline/types";
import type { ChatsSources, GroupIndex, UserIndex } from "./types.js";

export function buildGroupIndex(
  accountId: string,
  joinedChats: ChatsSources["joinedChats"],
  storedChatsByMid: Map<string, Chat>,
): GroupIndex {
  const groupByMid = new Map<
    string,
    { mid: string; name: string; raw?: Record<string, unknown>; detailMissing?: boolean }
  >();
  for (const chat of joinedChats) {
    const raw = (chat as unknown as { raw?: Record<string, unknown> }).raw ?? {};
    // 詳細取得に失敗した仮エントリ (名前空) は保存済みの名前を引き継ぐ
    groupByMid.set(chat.mid, {
      mid: chat.mid,
      name: chat.name || storedChatsByMid.get(chat.mid)?.name || "",
      raw,
      detailMissing: !chat.name,
    });

    // getChats(withMembers) で既に付いている memberMids をキャッシュへ
    try {
      const extra = raw.extra as { groupExtra?: { memberMids?: unknown } } | undefined;
      const mm = extra?.groupExtra?.memberMids;
      let memberMids: string[] = [];
      if (Array.isArray(mm)) memberMids = mm.map(String).filter((m) => m.startsWith("u"));
      else if (mm && typeof mm === "object") {
        memberMids = Object.keys(mm as Record<string, unknown>).filter((k) => k.startsWith("u"));
      }
      if (memberMids.length > 0) {
        const ps = String(raw.pictureStatus ?? raw.picturePath ?? "");
        const thumb = pictureStatusToUrl(ps);
        void vylinePutGroup(accountId, {
          chatMid: chat.mid,
          name: chat.name || storedChatsByMid.get(chat.mid)?.name || "",
          ...(thumb ? { thumbnailUrl: thumb } : {}),
          memberMids,
          members: memberMids.map((mid) => ({ mid, displayName: mid })),
        });
      }
    } catch {
      /* optional */
    }
  }
  return groupByMid;
}

export function buildUserIndex(users: ChatsSources["users"]): UserIndex {
  const userByMid = new Map<
    string,
    {
      mid: string;
      displayName: string;
      thumbnailUrl: string;
      userType?: number;
      statusMessage?: string;
    }
  >();
  for (const user of users) {
    const mid = user.mid;
    if (!mid) continue;
    const raw = user.raw as {
      targetProfileDetail?: {
        profileName?: string;
        pictureStatus?: string;
        statusMessage?: { text?: string } | string;
      };
      friendDetail?: { user?: { overriddenName?: string } };
      userType?: unknown;
    };
    const overriddenName = raw.friendDetail?.user?.overriddenName;
    const profileName = raw.targetProfileDetail?.profileName;
    const displayName = overriddenName || profileName || "(No Name)";
    const entry: {
      mid: string;
      displayName: string;
      thumbnailUrl: string;
      userType?: number;
      statusMessage?: string;
    } = {
      mid,
      displayName,
      thumbnailUrl: pictureStatusToUrl(raw.targetProfileDetail?.pictureStatus) ?? "",
    };
    const ut = userTypeToNum(raw.userType);
    if (ut != null) entry.userType = ut;
    const sm = raw.targetProfileDetail?.statusMessage;
    const smText = typeof sm === "string" ? sm : (sm as { text?: string } | undefined)?.text;
    if (smText) entry.statusMessage = smText;
    userByMid.set(mid, entry);
  }
  return userByMid;
}
