/**
 * lineService/contacts.ts — プロフィール・連絡先の集約モジュール。
 * 自分/友人/メンバーのプロフィール解決、premium 判定、好友追加・rename/delete。
 *
 * 実装は機能別に lineService/contacts/*.ts へ分割されている。
 * ここでは既存の facade（lineService.ts）向けに再 export するだけ。
 * 挙動は分割前と同一。
 *
 * - contacts/shared.ts: プロフィール画像・背景・誕生日・マッピングの純粋ヘルパー
 * - contacts/cache.ts: プロフィールキャッシュ・並行抑制・定数（全モジュール共用）
 * - contacts/myProfile.ts: 自分プロフィール・Premium 判定
 * - contacts/batch.ts: 連絡先バッチ取得
 * - contacts/members.ts: メンバー一覧・共通グループ
 * - contacts/contactProfile.ts: 相手プロフィール解決・友達追加
 * - contacts/update.ts: プロフィール更新・rename・削除
 */

export { pictureStatusToUrl, userTypeToNum } from "./contacts/shared.js";
export { groupProfileMiss } from "./contacts/cache.js";
export { fetchPremiumStatus, fetchProfile } from "./contacts/myProfile.js";
export { fetchContactsBatch } from "./contacts/batch.js";
export {
  loadVylineProfileCache,
  fetchChatMembersDetailed,
  getCommonGroupsForUser,
  fetchChatMemberMids,
} from "./contacts/members.js";
export { fetchContactProfile, addFriendByMid } from "./contacts/contactProfile.js";
export {
  updateMyProfile,
  updateMyProfileImage,
  updateMyProfileBackground,
  renameContact,
  deleteContactMid,
} from "./contacts/update.js";
