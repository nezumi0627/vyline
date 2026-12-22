/**
 * lineService/send.ts — 送信系の集約モジュール。
 * テキスト/メディア/スタンプ/emoji の送信、unsend/edit、reaction、combination sticker。
 *
 * 実装は機能別に lineService/send/*.ts へ分割されている。
 * ここでは既存の facade（lineService.ts）向けに再 export するだけ。
 * 挙動は分割前と同一。
 *
 * - send/message.ts: テキスト送信
 * - send/media.ts: メディア送信
 * - send/mediaBatch.ts: メディア一括送信
 * - send/stickers.ts: スタンプ・コンビネーションスタンプ
 * - send/manage.ts: 絵文字・取消・編集・リアクション
 * - send/mediaFlow.ts: メディア flow キャッシュ・判定（media/mediaBatch 共用）
 * - send/shared.ts: 送信済みメッセージの保存ヘルパー（message/stickers 共用）
 */

export { sendMessage } from "./send/message.js";
export type { SendResult } from "./send/shared.js";
export { sendMedia } from "./send/media.js";
export { sendMediaBatch } from "./send/mediaBatch.js";
export {
  sendSticker,
  canCreateCombinationSticker,
  isStickerAvailableForCombinationSticker,
  createCombinationSticker,
  sendCombinationSticker,
} from "./send/stickers.js";
export {
  sendLineEmoji,
  unsendMessage,
  editMessage,
  getMessageEditNotice,
  reactToMessage,
} from "./send/manage.js";
