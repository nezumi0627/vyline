/**
 * api/line.ts — BFF 層の集約モジュール
 *
 * HTTP リクエスト/レスポンスの整形のみ担当。
 * ビジネスロジックは service/lineService.ts に委譲する。
 *
 * ルート本体は機能別に api/line/*.ts へ分割されている。
 * 各モジュールは共有の lineRouter (./line/router.ts) へルートを登録し、
 * ここでは import 順＝登録順で読み込むだけ。挙動は分割前と同一。
 *
 * - bootstrap.ts: 初期データ・メッセージ読取・イベント・メディア取得・
 *   エクスポート・連絡先照会
 * - send.ts: 送信・スタンプ・絵文字・メディア送信・取消・編集
 * - e2ee.ts: E2EE ピア鍵・自己鍵ステータス
 * - read.ts: 既読・既読範囲（重複抑止つき）
 * - profile.ts: プロフィール・キャッシュ・メンバー・共通グループ
 * - manage.ts: チャット設定・連絡先・ブロック・リアクション・
 *   作成・招待・プロキシ
 * - restore.ts: デスクトップ復元
 * - call.ts: 通話
 * - liff.ts: LIFF（あみだくじ・スケジュール・アンケート）
 * - announcements.ts: チャットルームアナウンス
 * - backup.ts: iOS/Android バックアップ復元・VylineBackup・
 *   認証情報・ストレージ
 * - square.ts / notes.ts / albums.ts: Square・ノート・アルバム
 *
 * GET  /line/:accountId/profile
 * GET  /line/:accountId/chats
 * GET  /line/:accountId/messages/:chatMid?limit=30
 * GET  /line/:accountId/export/:chatMid?format=json|txt
 * GET  /line/:accountId/contact/:targetMid
 * POST /line/:accountId/send        { chatMid, text }
 * POST /line/:accountId/unsend      { messageId }
 * POST /line/:accountId/read        { chatMid }
 * PATCH /line/:accountId/profile    { displayName?, statusMessage?, … }
 * POST  /line/:accountId/profile/image       multipart/raw body
 * POST  /line/:accountId/profile/background  multipart/raw body
 * PATCH /line/:accountId/chats/:chatMid      { name? }
 * POST  /line/:accountId/chats/:chatMid/picture  image body
 * PATCH /line/:accountId/contacts/:mid       { displayNameOverride }
 * POST  /line/:accountId/call        { to?, chatMid?, callType, kind }
 */

import { recordingRouter } from "./recordings.js";
import { lineRouter } from "./line/router.js";
import "./line/square.js";
import "./line/notes.js";
import "./line/albums.js";
import "./line/bootstrap.js";
import "./line/send.js";
import "./line/e2ee.js";
import "./line/read.js";
import "./line/profile.js";
import "./line/manage.js";
import "./line/restore.js";
import "./line/call.js";
import "./line/liff.js";
import "./line/announcements.js";
import "./line/backup.js";

export { lineRouter };

lineRouter.route("/:accountId/recordings", recordingRouter);
