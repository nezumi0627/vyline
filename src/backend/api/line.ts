/**
 * api/line.ts — BFF 層の集約モジュール
 *
 * HTTP リクエスト/レスポンスの整形のみ担当。
 * ビジネスロジックは service/lineService.ts に委譲する。
 *
 * ルート本体は機能別に api/line/*.ts へ分割されている。
 * 各モジュールは自分のルーターを export し、ここで 1 つにまとめる。
 * 先に登録したルートが優先されるため、.route() の並び順を変えないこと。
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

import { createRouter } from "./openapi.js";
import { recordingRouter } from "./recordings.js";
import { squareRouter } from "./line/square.js";
import { notesRouter } from "./line/notes.js";
import { albumsRouter } from "./line/albums.js";
import { bootstrapRouter } from "./line/bootstrap.js";
import { sendRouter } from "./line/send.js";
import { e2eeRouter } from "./line/e2ee.js";
import { readRouter } from "./line/read.js";
import { profileRouter } from "./line/profile.js";
import { manageRouter } from "./line/manage.js";
import { restoreRouter } from "./line/restore.js";
import { callRouter } from "./line/call.js";
import { liffRouter } from "./line/liff.js";
import { announcementsRouter } from "./line/announcements.js";
import { backupRouter } from "./line/backup.js";

// 画面が使う型は、ファイルごとのルーターから読む。
// 全部をつないだ型にすると型チェックが遅くなるので、ここでは型に載せない。
export const lineRouter = createRouter();
lineRouter
  .route("/", squareRouter)
  .route("/", notesRouter)
  .route("/", albumsRouter)
  .route("/", bootstrapRouter)
  .route("/", sendRouter)
  .route("/", e2eeRouter)
  .route("/", readRouter)
  .route("/", profileRouter)
  .route("/", manageRouter)
  .route("/", restoreRouter)
  .route("/", callRouter)
  .route("/", liffRouter)
  .route("/", announcementsRouter)
  .route("/", backupRouter)
  .route("/:accountId/recordings", recordingRouter);
