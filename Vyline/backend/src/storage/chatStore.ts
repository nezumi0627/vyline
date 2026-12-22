/**
 * chatStore.ts — Desktop 相当のローカルメッセージキャッシュの集約モジュール
 *
 * SQLite を正本とする local-first キャッシュ。旧 JSON は初回移行専用。
 * 起動時はディスク → メモリで即返却、RPC はバックグラウンド同期。
 *
 * 実装は機能別に storage/chatStore/*.ts へ分割されている。
 * ここでは既存の import 側向けに再 export するだけ。挙動は分割前と同一。
 *
 * - chatStore/types.ts: ChatDb・ChatDbMeta 等の型
 * - chatStore/state.ts: インメモリキャッシュ状態・DB 読み込み・保存
 * - chatStore/preview.ts: メッセージプレビュー・比較ヘルパー
 * - chatStore/merge.ts: 既読マージ・キャッシュウォーム・upsert
 * - chatStore/restore.ts: 削除・取消・復元
 * - chatStore/read.ts: メッセージ・チャット読取・ブートストラップ
 * - chatStore/sync.ts: 操作同期カーソル・アウトボックス・バックアップ準備
 * - chatStore/import.ts: DB インポート・マージ・再構築
 */

export type { ChatDbRecords } from "./chatStore/types.js";
export {
  compareMessagesNewestFirst,
  callPreviewLabel,
  previewForMessage,
  isUnresolvedLastMessagePreview,
  shouldPreserveResolvedLastMessagePreview,
  isRawCallHistoryPreview,
  fillPreviewFromStoredMessage,
} from "./chatStore/preview.js";
export { releaseAccountChatCache, getChatCacheStats } from "./chatStore/state.js";
export {
  mergeStoredReadState,
  warmAccountCache,
  upsertChats,
  reconcileStoredUnreadWithReadPosition,
  upsertMessages,
  comparableStoredMessage,
} from "./chatStore/merge.js";
export {
  mergeRestoredMessageContent,
  insertRestoredMessages,
  applyLocalReadWatermark,
  markStoredMessagesReadThrough,
  softDeleteMessage,
  restoreDeletedMessage,
  markMessageRevoked,
  deleteRevokedMessage,
  filterLocallyDeletedMessages,
  restoreRevokedMessage,
} from "./chatStore/restore.js";
export {
  getMessageHistory,
  getMessages,
  findStoredMessageById,
  searchStoredMessages,
  getStoredChats,
  getStoredMessages,
  getLatestIncomingMessageIds,
  exportChatDb,
  getBootstrapPayload,
  getCacheMeta,
} from "./chatStore/read.js";
export type { BootstrapPayload } from "./chatStore/read.js";
export {
  getOperationSyncCursor,
  saveOperationSyncCursor,
  stageOperationInboxBatch,
  getPendingOperationInboxBatches,
  completeOperationInboxBatch,
  getTalkEventOutbox,
  saveBoxOrder,
  prepareChatDbBackup,
} from "./chatStore/sync.js";
export {
  importChatDb,
  mergeChatDbRecords,
  rebuildChatDbRecords,
  mergeImportedChatDb,
  rebuildAccountChatDb,
  flushAccountChatDb,
  listChatsWithCounts,
} from "./chatStore/import.js";
