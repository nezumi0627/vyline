/**
 * chats/types.ts — fetchChatsInner のフェーズ間で共有する型。
 */

import type { Chat } from "@vyline/types";
import type { getCacheMeta, getStoredChats } from "../../../storage/chatStore.js";
import type { requireClient } from "../runtime.js";

/** requireClient が返す LINE クライアント。 */
export type LineClient = ReturnType<typeof requireClient>;

export interface ChatsSources {
  messageBoxes: any[];
  joinedChats: Awaited<ReturnType<LineClient["fetchJoinedChats"]>>;
  users: Awaited<ReturnType<LineClient["fetchUsers"]>>;
  storedChats: Awaited<ReturnType<typeof getStoredChats>>;
  cacheMeta: Awaited<ReturnType<typeof getCacheMeta>>;
  storedIncomingIds: Record<string, string>;
  messageBoxesFetchFailed: boolean;
  joinedChatsFetchFailed: boolean;
}

export interface GroupIndexEntry {
  mid: string;
  name: string;
  raw?: Record<string, unknown>;
  detailMissing?: boolean;
}

export type GroupIndex = Map<string, GroupIndexEntry>;

export interface UserIndexEntry {
  mid: string;
  displayName: string;
  thumbnailUrl: string;
  userType?: number;
  statusMessage?: string;
}

export type UserIndex = Map<string, UserIndexEntry>;

export interface AssembleChatsArgs {
  messageBoxes: any[];
  groupByMid: GroupIndex;
  userByMid: UserIndex;
  joinedChatsFetchFailed: boolean;
  selfMid: string | undefined;
  storedChatsByMid: Map<string, Chat>;
  cacheMeta: Awaited<ReturnType<typeof getCacheMeta>>;
  storedIncomingIds: Record<string, string>;
  historyIncomingIds: Map<string, string>;
  joinedChats: ChatsSources["joinedChats"];
  users: ChatsSources["users"];
}

export type { Chat };
