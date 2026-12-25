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

export { ChatLockedError, NotLoggedInError, requireClient } from "./lineService/runtime.js";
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
  fetchBuddyChatBar,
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
  getPeerKeyStatusForAccount,
  acceptPeerKeyChangeForAccount,
  isPeerKeyChangedError,
} from "./lineService/e2ee.js";
export type { PeerKeyStatus } from "./lineService/e2ee.js";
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
export {
  getSelfKeyStatusForAccount,
  recheckSelfKeyForAccount,
  type SelfKeyMismatch,
  type SelfKeyUnverified,
  type SelfKeyStatus,
} from "./lineService/e2ee.js";

import { registerSessionServiceHooks } from "../line/clientManager.js";
import { vylineReleaseCache } from "../storage/vylineCache.js";
import { clearRegisteredAccountCaches } from "./lineService/cache.js";
import { warmLineCache } from "./lineService/chatCache.js";
import { detachFetchOps, processFetchedOperations } from "./lineService/sync.js";

/**
 * アカウント切替・ログアウト時に揮発キャッシュをまとめて解放する。
 * 各モジュールのキャッシュは cache.ts の registry に登録済みなので列挙不要
 * （新しいキャッシュの追加忘れによるリークを防ぐ）。永続ストレージの解放だけ個別に行う。
 */
async function clearAccountRuntimeCaches(accountId: string): Promise<void> {
  clearRegisteredAccountCaches(accountId);
  await vylineReleaseCache(accountId);
}

registerSessionServiceHooks({
  processOperations: processFetchedOperations,
  warmCache: warmLineCache,
  detachFetchOps,
  clearRuntimeCaches: clearAccountRuntimeCaches,
});
