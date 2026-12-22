/**
 * lineService/chats.ts — チャット一覧の組み立て。
 * MessageBox → Chat 変換、bootstrap、一覧キャッシュと preview 復号。
 */

import type { Chat } from "@vyline/types";
import { normalizeContentType } from "@vyline/types";
import { AuthService } from "../../auth/mod.js";
import { recordPreviewDecryptFailure, shouldSkipPreviewDecrypt } from "../previewDecryptBackoff.js";
import { getClient, enqueueTalkRpcBackground } from "../../line/clientManager.js";
import {
  vylineGetChatCacheEntries,
  vylinePutGroup,
  vylinePutProfile,
} from "../../storage/vylineCache.js";
import type { BootstrapPayload } from "../../storage/chatStore.js";
import {
  getLatestIncomingMessageIds,
  getStoredChats,
  getBootstrapPayload,
  getCacheMeta,
  upsertChats,
  reconcileStoredUnreadWithReadPosition,
  shouldPreserveResolvedLastMessagePreview,
  isUnresolvedLastMessagePreview,
  callPreviewLabel,
} from "../../storage/chatStore.js";
import type { StoredChat } from "../../storage/chatStoreTypes.js";
import { log, requireClient, resolveMyMid } from "./runtime.js";
import {
  decryptE2EEMessageSafe,
  ensureE2EEIdentityCached,
  ensureGroupE2EEKey,
  previewDecryptFailed,
  previewEnrichInflight,
} from "./e2ee.js";
import {
  CHATS_CACHE_MS,
  INCOMING_WATERMARK_MAX_LOOKUPS_PER_REFRESH,
  applyKnownChatMembership,
  chatMembershipStorage,
  chatsCache,
  fetchIncomingWatermarkFromHistory,
  fetchMessageBoxesCached,
  incomingWatermarkCache,
  incomingWatermarkCursorReachedTarget,
  incomingWatermarkHead,
} from "./chatCache.js";
import {
  fetchContactProfile,
  fetchContactsBatch,
  pictureStatusToUrl,
  userTypeToNum,
} from "./contacts.js";

// ─── helpers ──────────────────────────────────

function detectChatKind(mid: string): Chat["kind"] {
  if (mid.startsWith("c")) return "group";
  if (mid.startsWith("r")) return "room";
  if (mid.startsWith("u")) return "direct";
  return "unknown";
}

let incomingWatermarkLookupOffset = 0;

/** Keepメモ: 自分自身（mid === myMid）の直接トークに isSelf を立てる */
async function markSelfChats(accountId: string, chats: Chat[]): Promise<Chat[]> {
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
async function applyVylineCacheToChats(accountId: string, chats: Chat[]): Promise<Chat[]> {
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

function previewFromBoxMessage(msg: any | undefined): string {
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

function chatFromMessageBox(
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

export async function fetchBootstrap(accountId: string): Promise<BootstrapPayload> {
  requireClient(accountId);
  const payload = await getBootstrapPayload(accountId);
  payload.chats = await applyKnownChatMembership(accountId, payload.chats);
  if (payload.chats.length > 0) {
    payload.chats = await markSelfChats(accountId, payload.chats);
  }
  return payload;
}

/**
 * チャット一覧取得。
 * グループ/ルーム: client.fetchJoinedChats()
 * 友達 (direct): client.fetchUsers()
 */
export async function fetchChats(
  accountId: string,
  opts?: { light?: boolean; force?: boolean; refresh?: boolean },
): Promise<Chat[]> {
  const chats = await applyKnownChatMembership(accountId, await fetchChatsCore(accountId, opts));
  const enriched = await applyVylineCacheToChats(accountId, chats);
  return markSelfChats(accountId, enriched);
}

async function fetchChatsCore(
  accountId: string,
  opts?: { light?: boolean; force?: boolean; refresh?: boolean },
): Promise<Chat[]> {
  const now = Date.now();
  const memCached = chatsCache.entry(accountId);

  if (!opts?.force) {
    const local = await getStoredChats(accountId);
    if (local.length > 0) {
      const meta = await getCacheMeta(accountId);
      const chatsAge = meta.chatsSyncedAt
        ? now - Date.parse(meta.chatsSyncedAt)
        : Number.POSITIVE_INFINITY;
      // disk cache の freshness を正本にする。プロセス再起動直後に memory cache が
      // 空でも、disk cache が新鮮なら remote RPC は再実行しない。
      const needsBg = Boolean(opts?.refresh) || chatsAge > CHATS_CACHE_MS;

      if (needsBg) {
        const syncPromise = enqueueTalkRpcBackground(accountId, async () => {
          const fresh = await fetchChatsInner(accountId, {
            light: opts?.light ?? true,
          });
          chatsCache.set(accountId, fresh);
          return fresh;
        });

        // refresh=true: 最大 3s 待って新鮮な一覧を返す（失敗時はローカル）
        if (opts?.refresh) {
          try {
            const raced = await Promise.race([
              syncPromise.then((c) => ({ ok: true as const, c })),
              new Promise<{ ok: false }>((resolve) =>
                setTimeout(() => resolve({ ok: false }), 3_000),
              ),
            ]);
            if (raced.ok) return raced.c;
          } catch (err) {
            log.debug({ accountId, err }, "refresh chats sync failed — local");
          }
          return local;
        }

        void syncPromise.catch((err) => {
          log.debug({ accountId, err }, "background chats sync failed");
        });
      }
      if (memCached && now - memCached.at < CHATS_CACHE_MS) {
        return memCached.value;
      }
      if (chatsAge <= CHATS_CACHE_MS) {
        chatsCache.set(accountId, local, { at: now });
      }
      return local;
    }
  }

  if (!opts?.force && memCached && now - memCached.at < CHATS_CACHE_MS) {
    return memCached.value;
  }

  try {
    const chats = await enqueueTalkRpcBackground(accountId, () => fetchChatsInner(accountId, opts));
    chatsCache.set(accountId, chats, { at: now });
    return chats;
  } catch (err) {
    if (memCached) {
      log.debug({ accountId, err }, "fetchChats failed — returning memory cache");
      return memCached.value;
    }
    const local = await getStoredChats(accountId);
    if (local.length > 0) {
      log.debug({ accountId, err }, "fetchChats failed — returning disk cache");
      return local;
    }
    throw err;
  }
}

async function fetchChatsInner(accountId: string, opts?: { light?: boolean }): Promise<Chat[]> {
  const client = requireClient(accountId);
  let joinedChatsFetchFailed = false;
  let messageBoxesFetchFailed = false;

  const [messageBoxes, joinedChats, users, storedChats, cacheMeta, storedIncomingIds] =
    await Promise.all([
      fetchMessageBoxesCached(accountId, client, { forChats: true }).catch((err) => {
        messageBoxesFetchFailed = true;
        log.warn({ accountId, err }, "message box fetch failed — preserving cached chats");
        return [] as any[];
      }),
      client.fetchJoinedChats().catch((err) => {
        joinedChatsFetchFailed = true;
        log.warn({ accountId, err }, "fetchJoinedChats failed — preserving cached groups");
        return [] as Awaited<ReturnType<typeof client.fetchJoinedChats>>;
      }),
      client.fetchUsers().catch((err) => {
        log.warn({ accountId, err }, "fetchUsers failed — skipping friends");
        return [] as Awaited<ReturnType<typeof client.fetchUsers>>;
      }),
      getStoredChats(accountId),
      getCacheMeta(accountId),
      getLatestIncomingMessageIds(accountId).catch((): Record<string, string> => ({})),
    ]);
  const selfMid = client.base.profile?.mid;
  const historyIncomingIds = new Map<string, string>();
  if (selfMid && !opts?.light) {
    const candidates = messageBoxes.filter((box: any) => {
      const mid = String(box.id);
      const key = `${accountId}:${mid}`;
      let cached = incomingWatermarkCache.get(key);
      if (cached?.complete && cached.head !== incomingWatermarkHead(box)) {
        incomingWatermarkCache.delete(key);
        cached = undefined;
      }
      if (cached?.id) {
        historyIncomingIds.set(mid, cached.id);
        return false;
      }
      if (cached?.complete) return false;
      return (
        Number(box.unreadCount ?? 0) > 0 &&
        !storedIncomingIds[mid] &&
        !boxMeta(box, selfMid).lastIncomingMessageId &&
        Boolean(box.lastDeliveredMessageId)
      );
    });
    const start = candidates.length ? incomingWatermarkLookupOffset % candidates.length : 0;
    const unresolved = Array.from(
      { length: Math.min(candidates.length, INCOMING_WATERMARK_MAX_LOOKUPS_PER_REFRESH) },
      (_, index) => candidates[(start + index) % candidates.length],
    );
    incomingWatermarkLookupOffset += unresolved.length;
    // Advance at most eight chats by one short history page per refresh. Cursor state and
    // round-robin selection let later refreshes reach older messages and every unread chat.
    for (let offset = 0; offset < unresolved.length; offset += 4) {
      await Promise.all(
        unresolved.slice(offset, offset + 4).map(async (box: any) => {
          try {
            const mid = String(box.id);
            const key = `${accountId}:${mid}`;
            const cached = incomingWatermarkCache.get(key);
            let cursor = cached?.cursor ?? box.lastDeliveredMessageId;
            let catchupTarget = cached?.catchupTarget;
            let resumeCursor = cached?.resumeCursor;
            if (cached && !cached.complete && cached.head !== incomingWatermarkHead(box)) {
              catchupTarget ??= cached.headCursor;
              resumeCursor ??= cached.cursor;
              cursor = box.lastDeliveredMessageId;
            }
            const result = await fetchIncomingWatermarkFromHistory(client, box, selfMid, cursor);
            if (
              !result.id &&
              result.oldestId &&
              catchupTarget &&
              incomingWatermarkCursorReachedTarget(result.oldestId, catchupTarget)
            ) {
              cursor = resumeCursor ?? result.cursor;
              catchupTarget = undefined;
              resumeCursor = undefined;
            } else {
              cursor = result.cursor;
            }
            incomingWatermarkCache.set(key, {
              head: incomingWatermarkHead(box),
              headCursor: box.lastDeliveredMessageId,
              id: result.id ?? null,
              cursor,
              catchupTarget,
              resumeCursor,
              complete: result.complete,
            });
            if (result.id) historyIncomingIds.set(mid, result.id);
          } catch (err) {
            log.debug(
              { accountId, chatMid: String(box.id), err },
              "incoming watermark lookup failed",
            );
          }
        }),
      );
    }
  }
  const joinedMids = new Set(joinedChats.map((chat) => chat.mid));
  if (
    !messageBoxesFetchFailed &&
    !joinedChatsFetchFailed &&
    !messageBoxes.length &&
    !joinedMids.size &&
    !users.length &&
    storedChats.length
  ) {
    throw new Error("empty chat sync; retaining cached roster");
  }
  if (!joinedChatsFetchFailed && !messageBoxesFetchFailed) {
    await chatMembershipStorage.mutate(accountId, (membership) => {
      for (const chat of storedChats) {
        if (chat.kind === "group" || chat.kind === "room")
          membership[chat.mid] = joinedMids.has(chat.mid);
      }
      for (const box of messageBoxes) {
        const mid = String(box.id);
        if (/^[cr]/.test(mid)) membership[mid] = joinedMids.has(mid);
      }
      for (const mid of joinedMids) membership[mid] = true;
    });
  }

  const storedChatsByMid = new Map(storedChats.map((chat) => [chat.mid, chat]));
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
      client.base.profile?.mid,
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

  // Keep a previously decrypted preview when the latest box response only
  // contains an encrypted placeholder for the same message.
  const storedPreviewChats = await getStoredChats(accountId);
  const storedByMid = new Map(storedPreviewChats.map((chat) => [chat.mid, chat]));
  for (const chat of result) {
    const stored = storedByMid.get(chat.mid);
    const preview = stored?.lastMessagePreview;
    if (stored && preview && shouldPreserveResolvedLastMessagePreview(stored, chat)) {
      chat.lastMessagePreview = preview;
    }
  }

  // 公式（BOT）判定: userByMid に無い直接トーク相手は getContactsV3 で userType を取得
  // （fetchUsers はユーザー友達のみで、公式/ボットは含まれない）
  const needType = result
    .filter((c) => c.kind === "direct" && c.mid.startsWith("u") && !userByMid.has(c.mid))
    .map((c) => c.mid)
    .slice(0, 60);
  if (needType.length) {
    for (let i = 0; i < needType.length; i += 10) {
      try {
        const res = await client.base.relation.getContactsV3({ mids: needType.slice(i, i + 10) });
        for (const r of res.responses ?? []) {
          const mid = String((r as { targetUserMid?: unknown }).targetUserMid);
          if (!mid) continue;
          const ut = userTypeToNum((r as { userType?: unknown }).userType);
          if (ut !== 2) continue;
          const c = result.find((x) => x.mid === mid);
          if (c) c.isOfficial = true;
        }
      } catch {
        /* 公式判定はベストエフォート */
      }
    }
  }

  // E2EE の最終メッセージは text が空なので、上位チャットだけ復号してプレビューを埋める。
  // フロントは常に light で取るので、light でも裏で復号して保存し、次の取得で返す。
  // 保存済みの復号済みプレビューがあるもの・前に読めなかったものは試さない。
  if (!previewEnrichInflight.has(accountId)) {
    const toEnrich = result
      .filter((c) => {
        if (!isUnresolvedLastMessagePreview(c.lastMessagePreview)) return false;
        if (
          c.lastMessageId &&
          shouldSkipPreviewDecrypt(previewDecryptFailed, `${accountId}:${c.lastMessageId}`)
        ) {
          return false;
        }
        const box = boxById.get(c.mid) as { lastMessages?: unknown[] } | undefined;
        const last = box?.lastMessages?.[0] as { chunks?: unknown[]; text?: string } | undefined;
        return (
          Array.isArray(last?.chunks) &&
          last.chunks.length > 0 &&
          !(typeof last.text === "string" && last.text.trim())
        );
      })
      .slice(0, 30);

    // プレビュー復号は応答を待たせず非同期で（switch 時の「暗号化メッセージ」化を防ぐ）
    if (toEnrich.length > 0) previewEnrichInflight.add(accountId);
    void (async () => {
      if (toEnrich.length === 0) return;
      try {
        try {
          await ensureE2EEIdentityCached(client, accountId);
        } catch {
          /* ignore */
        }
        await Promise.all(
          toEnrich.map(async (chat) => {
            const box = boxById.get(chat.mid) as { lastMessages?: unknown[] } | undefined;
            const last = box?.lastMessages?.[0] as any;
            if (!last) return;
            try {
              await ensureGroupE2EEKey(client, accountId, chat.mid);
              const dec = await decryptE2EEMessageSafe(client, accountId, chat.mid, last);
              const preview = previewFromBoxMessage(dec);
              if (isUnresolvedLastMessagePreview(preview)) {
                if (chat.lastMessageId) {
                  recordPreviewDecryptFailure(
                    previewDecryptFailed,
                    `${accountId}:${chat.lastMessageId}`,
                  );
                }
                return;
              }
              chat.lastMessagePreview = preview;
            } catch {
              if (chat.lastMessageId) {
                recordPreviewDecryptFailure(
                  previewDecryptFailed,
                  `${accountId}:${chat.lastMessageId}`,
                );
              }
            }
          }),
        );
        await upsertChats(
          accountId,
          result.map((c) => {
            const row: StoredChat = {
              mid: c.mid,
              name: c.name,
              kind: c.kind,
              hasMessages: c.hasMessages,
              updatedAt: new Date().toISOString(),
            };
            if (c.lastMessageTime) row.lastMessageTime = c.lastMessageTime;
            if (c.lastMessageId) row.lastMessageId = c.lastMessageId;
            if (c.lastMessagePreview) row.lastMessagePreview = c.lastMessagePreview;
            if (c.thumbnailUrl) row.thumbnailUrl = c.thumbnailUrl;
            if (c.unreadCount != null) row.unreadCount = c.unreadCount;
            if (c.isOfficial) row.isOfficial = true;
            return row;
          }),
        );
      } catch {
        /* プレビュー復号はベストエフォート */
      } finally {
        previewEnrichInflight.delete(accountId);
      }
    })();
  }

  await upsertChats(
    accountId,
    result.map((c) => {
      const row: StoredChat = {
        mid: c.mid,
        name: c.name,
        kind: c.kind,
        hasMessages: c.hasMessages,
        updatedAt: new Date().toISOString(),
      };
      if (c.lastMessageTime) row.lastMessageTime = c.lastMessageTime;
      if (c.lastMessageId) row.lastMessageId = c.lastMessageId;
      if (c.lastMessagePreview) row.lastMessagePreview = c.lastMessagePreview;
      if (c.thumbnailUrl) row.thumbnailUrl = c.thumbnailUrl;
      if (c.unreadCount != null) row.unreadCount = c.unreadCount;
      if (c.isOfficial) row.isOfficial = true;
      return row;
    }),
    { boxOrder: messageBoxes.map((b: { id: string }) => String(b.id)) },
  );

  // VylineCache にも友達名・アイコンを載せる
  for (const user of users) {
    const mid = user.mid;
    if (!mid) continue;
    const u = userByMid.get(mid);
    if (u?.displayName) {
      void vylinePutProfile(accountId, {
        mid,
        displayName: u.displayName,
        thumbnailUrl: u.thumbnailUrl,
      });
    }
  }
  for (const chat of joinedChats) {
    const g = groupByMid.get(chat.mid);
    if (!g) continue;
    const ps = String(g.raw?.pictureStatus ?? g.raw?.picturePath ?? "");
    const thumb = pictureStatusToUrl(ps);
    const put: {
      chatMid: string;
      name: string;
      thumbnailUrl?: string;
      memberMids: string[];
      members: [];
    } = {
      chatMid: chat.mid,
      name: g.name || chat.mid,
      memberMids: [],
      members: [],
    };
    if (thumb) put.thumbnailUrl = thumb;
    void vylinePutGroup(accountId, put);
  }

  // 通常RPCに現れない復元済みチャットも一覧から消さない。
  // upsertChats は復元名・種別・最新履歴を保持するため、ここでディスク順を正本にして
  // live-only の left / official / profile 情報だけ重ねる。
  const liveByMid = new Map(result.map((chat) => [chat.mid, chat]));
  // 並びと新しい行は保存後から取る。比べる相手は、いまの保存で上書きされる前の行。
  const mergedResult = (await getStoredChats(accountId)).map((saved) => {
    const stored = storedChatsByMid.get(saved.mid) ?? saved;
    const live = liveByMid.get(stored.mid);
    if (!live) return stored;
    const storedTime = stored.lastMessageTime ?? 0;
    const liveTime = live.lastMessageTime ?? 0;
    const useStoredLast = storedTime > liveTime;
    const liveNameIsFallback = !live.name || live.name === live.mid || live.name === "(No Name)";
    return {
      ...stored,
      ...live,
      name: liveNameIsFallback && stored.name ? stored.name : live.name,
      kind: live.kind === "unknown" ? stored.kind : live.kind,
      hasMessages: stored.hasMessages || live.hasMessages,
      lastMessageTime: Math.max(storedTime, liveTime),
      ...(useStoredLast && stored.lastMessageId
        ? { lastMessageId: stored.lastMessageId }
        : live.lastMessageId
          ? { lastMessageId: live.lastMessageId }
          : stored.lastMessageId
            ? { lastMessageId: stored.lastMessageId }
            : {}),
      ...(useStoredLast && stored.lastMessagePreview
        ? { lastMessagePreview: stored.lastMessagePreview }
        : live.lastMessagePreview
          ? { lastMessagePreview: live.lastMessagePreview }
          : stored.lastMessagePreview
            ? { lastMessagePreview: stored.lastMessagePreview }
            : {}),
      ...(stored.restoredHistory || live.restoredHistory ? { restoredHistory: true } : {}),
    };
  });
  // 取得中に既読が確定したケースも返却直前の保存済み位置で反映する。
  const latestReadMeta = await getCacheMeta(accountId);
  for (let index = 0; index < mergedResult.length; index++) {
    const chat = mergedResult[index]!;
    mergedResult[index] = reconcileChatUnreadWithLocalRead(
      chat,
      latestReadMeta.localReadUpTo?.[chat.mid]?.messageId,
    );
  }

  log.debug(
    {
      accountId,
      count: mergedResult.length,
      activeBoxes: messageBoxes.length,
      friends: users.length,
      groups: joinedChats.length,
      restoredOnly: mergedResult.filter((chat) => !liveByMid.has(chat.mid)).length,
    },
    "chats fetched (desktop messageBox order + restored history)",
  );
  return mergedResult;
}
