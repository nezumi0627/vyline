/**
 * lineService/groups.ts — グループ/チャット管理。
 * 作成・招待・退出・設定、announcement、block 系。
 */

import { AuthService } from "../../auth/mod.js";
import { runSendRpc, runTalkRpcImmediate } from "../../line/clientManager.js";
import { banCreateGroup, isCreateGroupBanned } from "../../storage/featureLocks.js";
import { checkStickerGiftEligibility } from "../liffFeatures.js";
import { wrapSession } from "@vyline-dev/protocol";
import { getStoredChats } from "../../storage/chatStore.js";
import { assertChatUnlocked, log, requireClient, withTimeout } from "./runtime.js";
import { InflightCache, TtlCache } from "./cache.js";
import { chatsCache, invalidateMessageBoxesCache, rememberExitedChat } from "./chatCache.js";
import { groupProfileMiss, pictureStatusToUrl } from "./contacts.js";

/** グループ名変更 */
export async function updateChatName(
  accountId: string,
  chatMid: string,
  name: string,
): Promise<void> {
  await assertChatUnlocked(accountId, chatMid);
  const client = requireClient(accountId);
  await wrapSession(client).chat.updateName(chatMid, name);
  log.info({ accountId, chatMid, name }, "chat name updated");
}

/** Update the current user's notification preference for a group. */
export async function updateGroupNotifications(
  accountId: string,
  chatMid: string,
  disabled: boolean,
): Promise<void> {
  const client = requireClient(accountId);
  await client.base.talk.updateChat({
    request: {
      reqSeq: await client.base.getReqseq(),
      chat: { chatMid, notificationDisabled: disabled },
      updatedAttribute: "NOTIFICATION_SETTING",
    },
  });
}

/** Update whether members can join through an invitation ticket/link. */
export async function updateGroupJoinTicket(
  accountId: string,
  chatMid: string,
  prevented: boolean,
): Promise<void> {
  const client = requireClient(accountId);
  await client.base.talk.updateChat({
    request: {
      reqSeq: await client.base.getReqseq(),
      chat: { chatMid, extra: { groupExtra: { preventedJoinByTicket: prevented } } },
      updatedAttribute: "PREVENTED_JOIN_BY_TICKET",
    },
  });
  chatsCache.delete(accountId);
}

/** グループ画像変更（OBS + updateChat PICTURE_STATUS） */
export async function updateChatPicture(
  accountId: string,
  chatMid: string,
  bytes: Uint8Array,
  mime = "image/jpeg",
): Promise<{ picturePath: string; objId: string; objHash: string }> {
  await assertChatUnlocked(accountId, chatMid);
  const client = requireClient(accountId);
  const blob = new Blob([Uint8Array.from(bytes)], { type: mime });
  const result = await wrapSession(client).chat.uploadAndSetPicture(chatMid, blob);
  log.info({ accountId, chatMid, picturePath: result.picturePath }, "chat picture updated");
  return result;
}

/** グループ退出 — Desktop: TalkService_deleteSelfFromChat */
export async function leaveChat(
  accountId: string,
  chatMid: string,
): Promise<{ alreadyLeft?: boolean }> {
  await assertChatUnlocked(accountId, chatMid);
  const client = requireClient(accountId);
  try {
    await client.base.talk.deleteSelfFromChat({
      request: { chatMid },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // キック済みなどで既にメンバーでない → 退出済みとして成功扱い
    if (msg.includes("NOT_A_MEMBER") || msg.includes("NOT_AUTHORIZED_DEVICE")) {
      await rememberExitedChat(accountId, chatMid);
      groupProfileMiss.add(`${accountId}:${chatMid}`);
      invalidateMessageBoxesCache(accountId);
      chatsCache.delete(accountId);
      log.info({ accountId, chatMid }, "leaveChat: already not a member — treated as left");
      return { alreadyLeft: true };
    }
    // 空グループ（EMPTY_GROUP）も退出成功扱い
    if (msg.includes("EMPTY_GROUP") || msg.includes("empty group")) {
      await rememberExitedChat(accountId, chatMid);
      groupProfileMiss.add(`${accountId}:${chatMid}`);
      invalidateMessageBoxesCache(accountId);
      chatsCache.delete(accountId);
      log.info({ accountId, chatMid }, "leaveChat: empty group — treated as left");
      return { alreadyLeft: true };
    }
    throw err;
  }
  await rememberExitedChat(accountId, chatMid);
  groupProfileMiss.add(`${accountId}:${chatMid}`);
  invalidateMessageBoxesCache(accountId);
  chatsCache.delete(accountId);
  log.info({ accountId, chatMid }, "left chat");
  return {};
}

const BLOCKED_CACHE_TTL_MS = Number(process.env.VYLINE_BLOCKED_CACHE_TTL_MS ?? 5 * 60_000);

const BLOCKED_RPC_TIMEOUT_MS = Number(process.env.VYLINE_BLOCKED_RPC_TIMEOUT_MS ?? 8_000);

/**
 * 取得失敗時のフォールバック結果（stale または空）を短時間だけキャッシュする間隔。
 * 回線が恒常的にタイムアウトする環境では、失敗がキャッシュされないと
 * DM 送信のたびに RPC タイムアウト分（最大 8s）を丸ごと消費してしまう。
 */
const BLOCKED_NEGCACHE_MS = Number(process.env.VYLINE_BLOCKED_NEGCACHE_MS ?? 60_000);

/** ブロックリスト — Desktop: TalkService_getBlockedContactIds */
const blockedCache = new TtlCache<string[]>({ ttlMs: BLOCKED_CACHE_TTL_MS, maxSize: 32 });

const blockedInflight = new InflightCache<string[]>();

export async function getBlockedContactIds(
  accountId: string,
  opts?: { timeoutMs?: number },
): Promise<string[]> {
  const cached = blockedCache.get(accountId);
  if (cached) return cached;
  // 共有 Promise は常に既定の上限で走らせる。以前は最初に来た呼び出しの
  // timeoutMs が共有 Promise ごと打ち切っていたため、送信パス（2s）が
  // 先行すると通常取得（8s）まで失敗し、遅れて届いた成功結果も
  // blockedCache に書かれず捨てられていた（#500 Devin Review）。
  // 呼び出し側の timeoutMs は「待つ時間」の制限としてだけ外側で適用し、
  // 共有側は成功すれば必ずキャッシュへ反映する。
  const shared = blockedInflight.dedup(accountId, async () => {
    const client = requireClient(accountId);
    // 送信前の必須チェック。poll や復号バッチが詰まる background キューに
    // 並ばせると、復号できない履歴の処理に巻き込まれて送信ごと 8s で
    // タイムアウトする。結果は TTL キャッシュ＋inflight dedup で保護される
    // 単発 RPC なので、送信系と同じ即時実行にする。
    // 失敗時の stale/空リストでの継続は送信専用ラッパー
    // getBlockedContactIdsForSend 側の責務（#496 の分離を維持し、
    // 通常取得・差分同期では失敗を throw する）。
    const ids = await withTimeout(
      runTalkRpcImmediate(accountId, async () =>
        client.base.talk.getBlockedContactIds({ syncReason: "INTERNAL" }),
      ),
      BLOCKED_RPC_TIMEOUT_MS,
      "getBlockedContactIds",
    );
    const out = (ids ?? []).map(String);
    blockedCache.set(accountId, out);
    return out;
  });
  const timeoutMs = opts?.timeoutMs ?? BLOCKED_RPC_TIMEOUT_MS;
  if (timeoutMs === BLOCKED_RPC_TIMEOUT_MS) return shared;
  // 待ちだけを打ち切る。共有 Promise は走り続け、成功結果はキャッシュに入る。
  return withTimeout(shared, timeoutMs, "getBlockedContactIds");
}

/**
 * 送信専用: 取得に失敗しても送信を巻き込まない。
 * 前回取得できたリスト（TTL 切れでも）で代替し、キャッシュが一度も無ければ
 * 空リストで通す。ブロック判定は次回取得成功時に復帰する。
 * この fallback を通常の取得と共用すると、失敗が「空リストの取得成功」に
 * 化けて SQLite 差分同期が保存済みブロック情報を全削除してしまうため、
 * 送信パス以外からは使わないこと。
 */
const blockedSendFallbackCache = new TtlCache<string[]>({
  ttlMs: BLOCKED_NEGCACHE_MS,
  maxSize: 32,
});

export async function getBlockedContactIdsForSend(
  accountId: string,
  opts?: { timeoutMs?: number },
): Promise<string[]> {
  // 直近の失敗を negative-cache している間は、RPC タイムアウトを繰り返さず
  // 前回のフォールバック結果を即座に返す（ブロック判定の復帰は最大で
  // BLOCKED_NEGCACHE_MS だけ遅れる）。このキャッシュは送信専用で、通常の
  // 取得や SQLite 差分同期には影響しない。
  const negcached = blockedSendFallbackCache.get(accountId);
  if (negcached) return negcached;
  try {
    const ids = await getBlockedContactIds(accountId, opts);
    blockedSendFallbackCache.delete(accountId);
    return ids;
  } catch (err) {
    const stale = blockedCache.peek(accountId);
    log.warn(
      { accountId, err: err instanceof Error ? err.message : String(err), stale: Boolean(stale) },
      "getBlockedContactIds failed — send continues with stale/empty list",
    );
    const fallback = stale ?? [];
    blockedSendFallbackCache.set(accountId, fallback);
    return fallback;
  }
}

type BlockVerificationStatus = "blocked" | "not_blocked" | "skipped" | "unknown";

type BlockVerificationResult = {
  mid: string;
  status: BlockVerificationStatus;
  reason: string;
  official: boolean;
};

const BLOCK_VERIFICATION_MIN_INTERVAL_MS = Number(
  process.env.VYLINE_BLOCK_VERIFICATION_MIN_INTERVAL_MS ?? 120_000,
);

const blockVerificationLastRun = new TtlCache<true>({
  ttlMs: BLOCK_VERIFICATION_MIN_INTERVAL_MS,
  maxSize: 32,
});

const blockVerificationInflight = new InflightCache<BlockVerificationResult[]>();

const blockVerificationLastResults = new TtlCache<BlockVerificationResult[]>({
  ttlMs: null,
  maxSize: 32,
});

function isOfficialUser(user: { raw?: unknown }): boolean {
  const userType = (user.raw as { userType?: unknown } | undefined)?.userType;
  return userType === 2 || userType === "BOT";
}

/**
 * Beta-only local verification. The sticker-shop check is a read-only gift
 * eligibility request; it never sends or purchases a sticker.
 */
export async function verifyFriendBlockStatus(
  accountId: string,
  targetMid?: string,
): Promise<BlockVerificationResult[]> {
  const inflight = blockVerificationInflight.get(accountId);
  if (inflight) return inflight;

  if (blockVerificationLastRun.has(accountId)) {
    const cached = blockVerificationLastResults.get(accountId) ?? [];
    if (!targetMid) return cached;
    return cached.filter((result) => result.mid === targetMid).length > 0
      ? cached.filter((result) => result.mid === targetMid)
      : [
          {
            mid: targetMid,
            status: "unknown",
            reason: "確認済み結果を再利用できません。2分後に再確認してください",
            official: false,
          },
        ];
  }

  // ponytail: one sequential list pass is sufficient; per-contact probing would add API load and no stronger evidence.
  return blockVerificationInflight.dedup(
    accountId,
    async (): Promise<BlockVerificationResult[]> => {
      blockVerificationLastRun.set(accountId, true);
      try {
        const client = requireClient(accountId);
        const users = await client.fetchUsers();
        const giftResults = await checkStickerGiftEligibility(accountId);
        const friend = users.find((user) => user.mid === targetMid);
        const storedChatByMid = new Map(
          (await getStoredChats(accountId)).map((chat) => [chat.mid, chat]),
        );

        if (targetMid && !friend) {
          return [
            { mid: targetMid, status: "skipped", reason: "not a current friend", official: false },
          ];
        }

        if (targetMid && friend && isOfficialUser(friend)) {
          return [
            {
              mid: targetMid,
              status: "skipped",
              reason: "official account is excluded",
              official: true,
            },
          ];
        }

        const candidates = targetMid
          ? friend && !isOfficialUser(friend)
            ? [friend]
            : []
          : users.filter((user) => !isOfficialUser(user));
        const results = candidates.map((user): BlockVerificationResult => {
          const raw = user.raw as {
            targetProfileDetail?: { profileName?: string; pictureStatus?: string };
            friendDetail?: { user?: { overriddenName?: string } };
            pictureStatus?: string;
          };
          const storedChat = storedChatByMid.get(user.mid);
          const names = new Set(
            [
              storedChat?.name,
              raw.friendDetail?.user?.overriddenName,
              raw.targetProfileDetail?.profileName,
            ].filter((name): name is string => Boolean(name)),
          );
          const pictureUrls = new Set(
            [
              storedChat?.thumbnailUrl,
              pictureStatusToUrl(raw.targetProfileDetail?.pictureStatus ?? raw.pictureStatus),
            ].filter((url): url is string => Boolean(url)),
          );
          const matches = giftResults.filter(
            (result) =>
              names.has(result.name) ||
              Boolean(result.pictureUrl && pictureUrls.has(result.pictureUrl)),
          );
          if (matches.length !== 1) {
            return {
              mid: user.mid,
              status: "unknown",
              reason:
                matches.length === 0
                  ? `ギフト可否の対象プロフィールを特定できません（ショップ取得件数: ${giftResults.length}）`
                  : "表示名が重複しているため特定できません",
              official: false,
            };
          }
          const gift = matches[0]!;
          const blocked = !gift.giftable && gift.code === 16646;
          return {
            mid: user.mid,
            status: gift.giftable ? "not_blocked" : blocked ? "blocked" : "unknown",
            reason: gift.giftable
              ? "スタンプをギフト可能"
              : blocked
                ? "スタンプをギフト不可（HAR の拒否コード 16646）"
                : `スタンプをギフト不可（理由コード ${gift.code ?? "不明"}）`,
            official: false,
          };
        });
        blockVerificationLastResults.set(accountId, results);
        return results;
      } catch (error) {
        if (targetMid) {
          return [
            {
              mid: targetMid,
              status: "unknown",
              reason: error instanceof Error ? error.message : String(error),
              official: false,
            },
          ];
        }
        throw error;
      }
    },
  );
}

function invalidateBlockedCache(accountId: string): void {
  blockedCache.delete(accountId);
}

/** グループ作成 — Desktop: TalkService_createChat type=GROUP
 *  ABUSE_BLOCK 検知後は永続禁止（BAN リスク） */
export async function createGroupChat(
  accountId: string,
  name: string,
  memberMids: string[],
  mode: "group" | "room" = "group",
): Promise<{ chatMid: string; name: string }> {
  if (await isCreateGroupBanned(accountId)) {
    throw Object.assign(
      new Error("CREATE_GROUP_BANNED: group creation is permanently disabled after ABUSE_BLOCK"),
      {
        code: "CREATE_GROUP_BANNED",
      },
    );
  }

  const client = requireClient(accountId);
  const mids = [...new Set(memberMids.filter((m) => /^u[0-9a-f]{32}$/i.test(m)))];
  if (mids.length === 0) throw new Error("memberMids required");

  try {
    const res = await client.base.talk.createChat({
      request: {
        reqSeq: await client.base.getReqseq(),
        // LINE's supported createChat types distinguish invitation-based groups
        // from multi-person rooms that add selected contacts immediately.
        type: mode === "room" ? "ROOM" : "GROUP",
        name: name.trim() || "グループ",
        targetUserMids: mids,
        picturePath: "",
      },
    });
    const chat = res?.chat as { chatMid?: string; chatName?: string } | undefined;
    const chatMid = String(chat?.chatMid ?? "");
    if (!chatMid) throw new Error("createChat: no chatMid");
    invalidateMessageBoxesCache(accountId);
    chatsCache.delete(accountId);
    log.info({ accountId, chatMid, members: mids.length }, "group created");
    return { chatMid, name: String(chat?.chatName ?? name) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("ABUSE_BLOCK")) {
      await banCreateGroup(accountId, msg);
      throw Object.assign(
        new Error(
          "CREATE_GROUP_BANNED: LINE returned ABUSE_BLOCK. Group creation is permanently disabled to avoid account ban.",
        ),
        { code: "CREATE_GROUP_BANNED", cause: err },
      );
    }
    throw err;
  }
}

/** グループ招待 — Desktop: TalkService_inviteIntoChat */
export async function inviteToGroupChat(
  accountId: string,
  chatMid: string,
  memberMids: string[],
): Promise<void> {
  await assertChatUnlocked(accountId, chatMid);
  const client = requireClient(accountId);
  const mids = [...new Set(memberMids.filter((m) => m.startsWith("u")))];
  if (mids.length === 0) throw new Error("memberMids required");
  await client.base.talk.inviteIntoChat({
    chatMid,
    targetUserMids: mids,
  });
  log.info({ accountId, chatMid, members: mids.length }, "invited to group");
}

/** 連絡先ブロック — Desktop: TalkService_blockContact */
export async function blockContactMid(accountId: string, mid: string): Promise<void> {
  await assertChatUnlocked(accountId, mid);
  const client = requireClient(accountId);
  await client.base.talk.blockContact({
    reqSeq: await client.base.getReqseq(),
    id: mid,
  });
  invalidateBlockedCache(accountId);
  log.info({ accountId, mid }, "contact blocked");
}

export async function unblockContactMid(accountId: string, mid: string): Promise<void> {
  await assertChatUnlocked(accountId, mid);
  const client = requireClient(accountId);
  await client.base.talk.unblockContact({
    reqSeq: await client.base.getReqseq(),
    id: mid,
  });
  invalidateBlockedCache(accountId);
  log.info({ accountId, mid }, "contact unblocked");
}

/**
 * モバイルプッシュ通知の有効/無効 — Desktop: TalkService_setNotificationsEnabled (type=USER)
 *
 * 加えて Settings.notificationEnable（マスタースイッチ）を同じ値に揃える。
 * これが OFF のままだと USER フラグを切り替えても端末に通知が届かない
 * （「有効化したのに効かない」の主因）。
 */
export async function setNotificationsEnabled(
  accountId: string,
  enablement: boolean,
): Promise<{ userFlag: boolean; masterEnable: boolean }> {
  await AuthService.tryRefreshToken(accountId);

  const client = requireClient(accountId);
  const mid = client.base.profile?.mid;
  if (!mid) throw new Error("self MID not found — login required");

  await client.base.talk.setNotificationsEnabled({
    reqSeq: await client.base.getReqseq(),
    type: 0,
    target: mid,
    enablement,
  });

  // マスタースイッチの整合
  let masterEnable = enablement;
  try {
    const settings = (await client.base.talk.getSettings({ syncReason: 0 })) as {
      notificationEnable?: boolean;
    };
    if ((settings.notificationEnable ?? true) !== enablement) {
      await client.base.talk.updateSettingsAttributes2({
        reqSeq: await client.base.getReqseq(),
        settings: { notificationEnable: enablement },
        attributesToUpdate: ["NOTIFICATION_ENABLE"],
      });
      log.info({ accountId, enablement }, "Settings.notificationEnable updated");
    } else {
      masterEnable = settings.notificationEnable ?? enablement;
    }
  } catch (err) {
    // マスタースイッチ更新の失敗は警告に留める（USER フラグは反映済み）
    log.warn(
      { accountId, err: err instanceof Error ? err.message : String(err) },
      "Settings.notificationEnable sync failed",
    );
  }

  log.info({ accountId, enablement }, "notificationsEnabled updated");
  return { userFlag: true, masterEnable };
}

/** チャットルームのアナウンス一覧 — Desktop: TalkService_getChatRoomAnnouncements */
export async function getChatRoomAnnouncements(
  accountId: string,
  chatMid: string,
): Promise<
  Array<{
    announcementSeq: string;
    type: string;
    text: string;
    link: string;
    creatorMid: string;
    createdTime: number;
  }>
> {
  const client = requireClient(accountId);
  const res = await withTimeout(
    client.base.talk.getChatRoomAnnouncements({ chatRoomMid: chatMid }),
    12_000,
    "getChatRoomAnnouncements",
  );
  const list = (res ?? []) as unknown as Array<{
    announcementSeq: number | bigint;
    type?: number | string;
    contents?: { text?: string; link?: string };
    creatorMid?: string;
    createdTime?: number | bigint;
  }>;
  return list.map((a) => ({
    announcementSeq: String(a.announcementSeq),
    type: a.type === 0 || a.type === "MESSAGE" ? "MESSAGE" : String(a.type ?? "MESSAGE"),
    text: a.contents?.text ?? "",
    link: a.contents?.link ?? "",
    creatorMid: a.creatorMid ?? "",
    createdTime: a.createdTime ? Number(a.createdTime) : 0,
  }));
}

/** メッセージをアナウンスとしてピン留め — Desktop: TalkService_createChatRoomAnnouncement */
export async function createChatRoomAnnouncement(
  accountId: string,
  chatMid: string,
  text: string,
  messageId?: string,
): Promise<{ announcementSeq: string }> {
  const client = requireClient(accountId);
  const link = messageId
    ? `line://nv/chatMsg?chatId=${chatMid}&messageId=${messageId}`
    : `line://nv/chat/${chatMid}`;
  const res = await runSendRpc(
    accountId,
    async () =>
      withTimeout(
        client.base.talk.createChatRoomAnnouncement({
          reqSeq: await client.base.getReqseq(),
          chatRoomMid: chatMid,
          type: "MESSAGE",
          contents: { text, link },
        }),
        30_000,
        "createChatRoomAnnouncement",
      ),
    { timeoutMs: 35_000 },
  );
  return { announcementSeq: String((res as { announcementSeq: number | bigint }).announcementSeq) };
}

/** アナウンスの解除（ピン解除）— Desktop: TalkService_removeChatRoomAnnouncement */
export async function removeChatRoomAnnouncement(
  accountId: string,
  chatMid: string,
  announcementSeq: string | number,
): Promise<void> {
  const client = requireClient(accountId);
  await runSendRpc(
    accountId,
    async () =>
      withTimeout(
        client.base.talk.removeChatRoomAnnouncement({
          reqSeq: await client.base.getReqseq(),
          chatRoomMid: chatMid,
          announcementSeq: BigInt(announcementSeq),
        }),
        15_000,
        "removeChatRoomAnnouncement",
      ),
    { timeoutMs: 20_000 },
  );
  log.info({ accountId, chatMid, announcementSeq }, "chat announcement removed");
}

/** ログアウト/アカウント切替時にこのモジュールの揮発キャッシュを解放する。 */
