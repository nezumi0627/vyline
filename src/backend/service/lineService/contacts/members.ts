/**
 * lineService/contacts/members.ts — プロフィール・連絡先: メンバー一覧・共通グループ。
 *
 * lineService/contacts.ts から挙動を変えずに切り出したもの。
 */

import { AuthService } from "../../../auth/mod.js";
import {
  vylineGetGroup,
  vylineGroupNeedsRefresh,
  vylineLoadCache,
  vylinePutGroup,
} from "../../../storage/vylineCache.js";
import { READ_MEMBERS_TIMEOUT_MS, log, requireClient, withTimeout } from "../runtime.js";
import { fetchContactsBatch } from "./batch.js";
import { fetchContactProfile } from "./contactProfile.js";

export async function loadVylineProfileCache(accountId: string) {
  const db = await vylineLoadCache(accountId);
  return { profiles: db.profiles, groups: db.groups };
}

/**
 * グループメンバー一覧（VylineCache + getChats(withMembers) + バッチプロフィール）
 */
export async function fetchChatMembersDetailed(
  accountId: string,
  chatMid: string,
): Promise<{
  chatMid: string;
  name: string;
  thumbnailUrl?: string;
  members: Array<{
    mid: string;
    displayName: string;
    thumbnailUrl?: string;
    statusMessage?: string;
  }>;
  fromCache?: boolean;
}> {
  // Refresh token before making member list request
  await AuthService.tryRefreshToken(accountId);

  const cached = await vylineGetGroup(accountId, chatMid);
  if (cached && !vylineGroupNeedsRefresh(cached) && cached.members.length > 0) {
    const members = cached.members.map((m) => {
      const row: { mid: string; displayName: string; thumbnailUrl?: string } = {
        mid: m.mid,
        displayName: m.displayName,
      };
      if (m.thumbnailUrl) row.thumbnailUrl = m.thumbnailUrl;
      return row;
    });
    const out: {
      chatMid: string;
      name: string;
      thumbnailUrl?: string;
      members: typeof members;
      fromCache: true;
    } = { chatMid, name: cached.name, members, fromCache: true };
    if (cached.thumbnailUrl) out.thumbnailUrl = cached.thumbnailUrl;
    return out;
  }

  const memberMids = await fetchChatMemberMids(accountId, chatMid);

  // メンバーが取得できずキャッシュにデータがある場合はキャッシュを使う
  if (memberMids.length === 0 && cached?.members.length) {
    const cachedMembers = cached.members.map((m) => {
      const row: { mid: string; displayName: string; thumbnailUrl?: string } = {
        mid: m.mid,
        displayName: m.displayName,
      };
      if (m.thumbnailUrl) row.thumbnailUrl = m.thumbnailUrl;
      return row;
    });
    const out = { chatMid, name: cached.name, members: cachedMembers, fromCache: true };
    if (cached.thumbnailUrl) (out as { thumbnailUrl?: string }).thumbnailUrl = cached.thumbnailUrl;
    return out;
  }

  let name = cached?.name ?? chatMid;
  let thumbnailUrl = cached?.thumbnailUrl;
  try {
    const groupProf = await fetchContactProfile(accountId, chatMid);
    if (groupProf) {
      name = groupProf.displayName || name;
      thumbnailUrl = groupProf.thumbnailUrl || thumbnailUrl;
    }
  } catch {
    /* skip */
  }

  const profiles = await fetchContactsBatch(accountId, memberMids);
  const members = memberMids.map((mid) => {
    const p = profiles.get(mid);
    const row: {
      mid: string;
      displayName: string;
      thumbnailUrl?: string;
      statusMessage?: string;
    } = {
      mid,
      displayName:
        p?.displayName && !/^[ucr][0-9a-f]{32}$/i.test(p.displayName) ? p.displayName : mid,
    };
    if (p?.thumbnailUrl) row.thumbnailUrl = p.thumbnailUrl;
    if (p?.statusMessage) row.statusMessage = p.statusMessage;
    return row;
  });

  const groupPut: {
    chatMid: string;
    name: string;
    thumbnailUrl?: string;
    memberMids: string[];
    members: Array<{ mid: string; displayName: string; thumbnailUrl?: string }>;
  } = {
    chatMid,
    name,
    memberMids,
    members: members.map((m) => {
      const row: { mid: string; displayName: string; thumbnailUrl?: string } = {
        mid: m.mid,
        displayName: m.displayName,
      };
      if (m.thumbnailUrl) row.thumbnailUrl = m.thumbnailUrl;
      return row;
    }),
  };
  if (thumbnailUrl) groupPut.thumbnailUrl = thumbnailUrl;

  // メンバー名がすべてMIDのままならキャッシュを汚染しない（要再試行）
  const resolvedCount = members.filter((m) => !/^[ucr][0-9a-f]{32}$/i.test(m.displayName)).length;
  const allUnresolved = memberMids.length > 0 && resolvedCount === 0;
  if (!allUnresolved) {
    void vylinePutGroup(accountId, groupPut);
  } else {
    log.debug(
      { accountId, chatMid, memberMids: memberMids.length },
      "fetchChatMembersDetailed: all profiles unresolved — skip cache write",
    );
  }

  const result: {
    chatMid: string;
    name: string;
    thumbnailUrl?: string;
    members: typeof members;
  } = { chatMid, name, members };
  if (thumbnailUrl) result.thumbnailUrl = thumbnailUrl;
  return result;
}

type CommonGroupInfo = {
  chatMid: string;
  name: string;
  thumbnailUrl?: string;
  memberMids: string[];
};

/**
 * 指定ユーザーと共通のグループを VylineCache（groups DB）から一括読みで返す。
 * メモリ DB の一括走査なので RPC なしで即返る（未読込グループも対象）。
 */
export async function getCommonGroupsForUser(
  accountId: string,
  targetMid: string,
  opts?: { excludeChatMid?: string },
): Promise<CommonGroupInfo[]> {
  const db = await vylineLoadCache(accountId);
  const hits: CommonGroupInfo[] = [];
  for (const group of Object.values(db.groups)) {
    if (!group || !Array.isArray(group.memberMids)) continue;
    if (!group.memberMids.includes(targetMid)) continue;
    if (opts?.excludeChatMid && group.chatMid === opts.excludeChatMid) continue;
    if (group.memberMids.length === 0) continue;
    const info: CommonGroupInfo = {
      chatMid: group.chatMid,
      name: group.name || group.chatMid,
      memberMids: group.memberMids,
    };
    if (group.thumbnailUrl) info.thumbnailUrl = group.thumbnailUrl;
    hits.push(info);
  }
  // 直近の参加順（name 昇順・安定）に並べる
  hits.sort((a, b) => a.name.localeCompare(b.name, "ja"));
  return hits;
}

/** 友達以外（グループメンバー等）も含め u* プロフィールを段階的に解決 */
export async function fetchChatMemberMids(accountId: string, chatMid: string): Promise<string[]> {
  if (!chatMid.startsWith("c") && !chatMid.startsWith("r")) return [];
  const client = requireClient(accountId);
  try {
    // Desktop 準拠: getChat 単体ではなく getChats 一覧 API でメンバー付き取得
    const res = await withTimeout(
      client.base.talk.getChats({
        chatMids: [chatMid],
        withMembers: true,
        withInvitees: true,
      }),
      READ_MEMBERS_TIMEOUT_MS,
      "getChats.members",
    );
    const chat = (res as { chats?: unknown[] })?.chats?.[0] as
      | {
          extra?: {
            groupExtra?: { memberMids?: unknown };
            peerExtra?: unknown;
          };
        }
      | undefined;
    if (!chat) return [];

    const mids = chat.extra?.groupExtra?.memberMids;
    if (Array.isArray(mids)) return mids.map(String).filter((m) => m.startsWith("u"));
    if (mids && typeof mids === "object") {
      // GroupExtra.memberMids: Record<mid, joinedAt>
      return Object.keys(mids as Record<string, unknown>).filter((k) => k.startsWith("u"));
    }
    return [];
  } catch (err) {
    log.debug({ accountId, chatMid, err }, "fetchChatMemberMids failed");
    return [];
  }
}

// ─── Profile / Chat admin / Contacts (domain facade) ───────────────────────
// Desktop: TalkService_updateProfileAttributes / updateChat / updateContactSetting

/** 自分プロフィール属性更新（表示名・ステメ等） */
