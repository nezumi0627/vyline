/**
 * lineService/chats.ts — チャット一覧の組み立て（バレル）。
 *
 * 実装は service/lineService/chats/ 配下のモジュールに分割。
 * fetchChatsInner はフェーズ関数（sources / watermarks / membership /
 * indexes / assemble / previews / officials / enrich / persist / merge）
 * に分解され、fetch.ts がオーケストレーションする。公開面・挙動は変更なし。
 */

export { boxMeta, reconcileChatUnreadWithLocalRead } from "./chats/helpers.js";
export { fetchBuddyChatBar } from "./chats/chatbar.js";
export type { BuddyChatBarResult } from "./chats/chatbar.js";
export { fetchBootstrap, fetchChats } from "./chats/fetch.js";
