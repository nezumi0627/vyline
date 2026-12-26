/**
 * pushDisplay.ts
 *
 * Web Push 通知の表示内容（タイトル・本文・送信者名・アイコン）を決める。
 * 送信者名とアバターはプロフィール / グループのキャッシュからのみ読む。
 * キャッシュに無ければ RPC はしない（Push はベストエフォートで、同期の
 * 遅延を増やさない）。解決できない項目は汎用表示へフォールバックする。
 */
import { vylineGetGroup, vylineGetProfile } from "../storage/vylineCache.js";

export type PushDisplayInput = {
  chatMid: string;
  senderMid: string;
  /** メッセージ本文（表示用に切り詰め済み）。空なら既定文言を使う。 */
  text: string;
};

export type PushDisplay = {
  chatMid: string;
  title: string;
  body: string;
  senderName?: string;
  iconUrl?: string;
};

export type PushDisplayLookups = {
  getProfile?: (
    accountId: string,
    mid: string,
  ) => Promise<{ displayName: string; thumbnailUrl?: string } | null>;
  getGroup?: (
    accountId: string,
    chatMid: string,
  ) => Promise<{
    name: string;
    members: Array<{ mid: string; displayName: string; thumbnailUrl?: string }>;
  } | null>;
};

function looksLikeMid(value: string): boolean {
  return /^[ucr][0-9a-f]{32}$/i.test(value.trim());
}

function cleanName(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const name = value.trim();
  if (!name || looksLikeMid(name)) return undefined;
  return name;
}

/**
 * タイトルは画面内通知と同じくトーク名にする。1:1 は送信者名、
 * グループ / ルームはグループ名。グループでは本文の先頭に送信者名を
 * 付けて誰の発言か分かるようにする。失敗しても汎用表示を返し、投げない。
 */
export async function resolvePushDisplay(
  accountId: string,
  input: PushDisplayInput,
  lookups: PushDisplayLookups = {},
): Promise<PushDisplay> {
  const getProfile = lookups.getProfile ?? vylineGetProfile;
  const getGroup = lookups.getGroup ?? vylineGetGroup;
  const body = input.text ? input.text : "新しいメッセージ";
  const fallback: PushDisplay = { chatMid: input.chatMid, title: "Vyline", body };
  try {
    const isGroup = input.chatMid.startsWith("c") || input.chatMid.startsWith("r");
    let senderName: string | undefined;
    let iconUrl: string | undefined;
    const profile = await getProfile(accountId, input.senderMid);
    if (profile) {
      senderName = cleanName(profile.displayName);
      if (profile.thumbnailUrl) iconUrl = profile.thumbnailUrl;
    }
    let groupName: string | undefined;
    if (isGroup) {
      const group = await getGroup(accountId, input.chatMid);
      if (group) {
        groupName = cleanName(group.name);
        if (!senderName || !iconUrl) {
          const member = group.members.find((m) => m.mid === input.senderMid);
          if (member) {
            if (!senderName) senderName = cleanName(member.displayName);
            if (!iconUrl && member.thumbnailUrl) iconUrl = member.thumbnailUrl;
          }
        }
      }
    }
    if (isGroup) {
      return {
        chatMid: input.chatMid,
        title: groupName ?? senderName ?? "Vyline",
        body: senderName ? `${senderName}: ${body}` : body,
        ...(senderName ? { senderName } : {}),
        ...(iconUrl ? { iconUrl } : {}),
      };
    }
    return {
      chatMid: input.chatMid,
      title: senderName ?? "Vyline",
      body,
      ...(senderName ? { senderName } : {}),
      ...(iconUrl ? { iconUrl } : {}),
    };
  } catch {
    return fallback;
  }
}
