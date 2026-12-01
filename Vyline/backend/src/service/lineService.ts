/**
 * service/lineService.ts
 *
 * Vyline protocol client を直接触る Service 層。
 * HTTP の概念を持たない純粋なビジネスロジック。
 * BFF (api/) はここを呼ぶだけ。
 *
 * 実装はドメインごとに lineService/ 以下のモジュールへ分割されている。
 * このファイルは公開インターフェースを変えない facade として全て re-export する。
 */

export { restoreRevokedMessage, getMessageHistory } from "../storage/chatStore.js";

import { CallNotAllowedError, callAllowlistHint } from "../call/allowlist.js";

export { CallNotAllowedError, callAllowlistHint };

import { loadLockedChats, setChatLocked } from "../storage/chatLockStore.js";

export { loadLockedChats, setChatLocked };

export {
  ChatLockedError,
  assertChatUnlocked,
  setBoundedCacheEntry,
  NotLoggedInError,
} from "./lineService/runtime.js";
export {
  incomingWatermarkHead,
  incomingIdFromRawMessages,
  incomingWatermarkPageResult,
  incomingWatermarkCursorReachedTarget,
} from "./lineService/chatCache.js";
export {
  fetchProfile,
  fetchContactsBatch,
  loadVylineProfileCache,
  fetchChatMembersDetailed,
  getCommonGroupsForUser,
  fetchContactProfile,
  addFriendByMid,
  fetchChatMemberMids,
  updateMyProfile,
  updateMyProfileImage,
  updateMyProfileBackground,
  renameContact,
  deleteContactMid,
} from "./lineService/contacts.js";
export {
  markAsRead,
  rethrowReadReceiptFailure,
  readTargetsFromMessageBoxes,
  markAsReadBatch,
  markAllAsRead,
  fetchReadRanges,
  normalizeMessageReadRanges,
  peerReadUpToMessageId,
  memberReadWatermarks,
  attachGroupReadReceipts,
  getReadReceiptsForChat,
} from "./lineService/readReceipts.js";
export {
  boxMeta,
  reconcileChatUnreadWithLocalRead,
  fetchBootstrap,
  fetchChats,
} from "./lineService/chats.js";
export { fetchMessagesSince, fetchMessages } from "./lineService/messages.js";
export { pollTalkEvents, runAccountIndex } from "./lineService/sync.js";
export { subscribeTalkEventSeqs, talkEventBufferSeq } from "./lineService/sync.js";
export {
  sendMessage,
  sendMedia,
  sendMediaBatch,
  sendSticker,
  canCreateCombinationSticker,
  isStickerAvailableForCombinationSticker,
  createCombinationSticker,
  sendCombinationSticker,
  sendLineEmoji,
  unsendMessage,
  editMessage,
  getMessageEditNotice,
  reactToMessage,
} from "./lineService/send.js";
export {
  updateChatName,
  updateGroupNotifications,
  updateGroupJoinTicket,
  updateChatPicture,
  leaveChat,
  getBlockedContactIds,
  verifyFriendBlockStatus,
  createGroupChat,
  inviteToGroupChat,
  blockContactMid,
  unblockContactMid,
  setNotificationsEnabled,
  getChatRoomAnnouncements,
  createChatRoomAnnouncement,
  removeChatRoomAnnouncement,
} from "./lineService/groups.js";
export { fetchMessageMedia } from "./lineService/media.js";
export {
  startDirectCall,
  stopDirectCall,
  getDirectCallStatus,
  listDirectCalls,
  acquireCallRoute,
  acquireGroupCallRoute,
  getGroupCallStatus,
} from "./lineService/calls.js";
export { fetchStickersCatalog } from "./lineService/stickers.js";

import { registerSessionServiceHooks } from "../line/clientManager.js";
import { vylineReleaseCache } from "../storage/vylineCache.js";
import { clearChatCachesForAccount, warmLineCache } from "./lineService/chatCache.js";
import { clearContactCachesForAccount } from "./lineService/contacts.js";
import { clearE2eeCachesForAccount } from "./lineService/e2ee.js";
import { clearGroupCachesForAccount } from "./lineService/groups.js";
import { clearMediaCachesForAccount } from "./lineService/media.js";
import { clearMessageCachesForAccount } from "./lineService/messages.js";
import { clearReadReceiptCachesForAccount } from "./lineService/readReceipts.js";
import { clearRuntimeAccountCaches } from "./lineService/runtime.js";
import { clearSendCachesForAccount } from "./lineService/send.js";
import { clearStickerCachesForAccount } from "./lineService/stickers.js";
import { clearGroupCallStatus } from "./lineService/calls.js";
import { detachFetchOps, processFetchedOperations } from "./lineService/sync.js";

/** アカウント切替・ログアウト時に揮発キャッシュをまとめて解放する。 */
async function clearAccountRuntimeCaches(accountId: string): Promise<void> {
  clearContactCachesForAccount(accountId);
  clearChatCachesForAccount(accountId);
  clearMessageCachesForAccount(accountId);
  clearSendCachesForAccount(accountId);
  clearE2eeCachesForAccount(accountId);
  clearMediaCachesForAccount(accountId);
  clearRuntimeAccountCaches(accountId);
  clearGroupCachesForAccount(accountId);
  clearStickerCachesForAccount(accountId);
  clearGroupCallStatus(accountId);
  await Promise.all([clearReadReceiptCachesForAccount(accountId), vylineReleaseCache(accountId)]);
}

registerSessionServiceHooks({
  processOperations: processFetchedOperations,
  warmCache: warmLineCache,
  detachFetchOps,
  clearRuntimeCaches: clearAccountRuntimeCaches,
});
