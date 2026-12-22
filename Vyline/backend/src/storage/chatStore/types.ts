/**
 * storage/chatStore/types.ts — ローカルメッセージキャッシュ: ChatDb・ChatDbMeta 等の型。
 *
 * storage/chatStore.ts から挙動を変えずに切り出したもの。
 */

import type { StoredChat, StoredMessage } from "../chatStoreTypes.js";

export interface ChatDbMeta {
  /** getMessageBoxes の lastOpRevision（差分同期用・将来） */
  lastOpRevision?: string;
  /** Desktop 準拠: messageBoxes 返却順 */
  boxOrder?: string[];
  chatsSyncedAt?: string;
  /** chatMid → ISO */
  messagesSyncedAt?: Record<string, string>;
  /** 自分が受信メッセージを既読にした最終位置（復元DBにも適用する）。 */
  localReadUpTo?: Record<string, { messageId: string; at: string }>;
}

export interface ChatDb {
  meta: ChatDbMeta;
  chats: Record<string, StoredChat>;
  messages: Record<string, Record<string, StoredMessage>>;
}

export interface ChatDbRecords {
  meta?: ChatDbMeta;
  chats: Record<string, StoredChat>;
  messages: Record<string, Record<string, StoredMessage>>;
}

export interface ChatDbMergeResult {
  importedChats: number;
  skippedChats: number;
  importedMessages: number;
  skippedMessages: number;
}

export type MessageCursor = Pick<StoredMessage, "id" | "createdTime">;
