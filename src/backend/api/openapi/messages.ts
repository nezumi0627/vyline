/** openapi/messages.ts — messages ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, chatMid, pathParam, ok, error, jsonRes, okRes, body } from "./helpers.js";

export const messagesRoutes: Array<[string, Method, OpSpec]> = [
  // ── messages ────────────────────────────────────────────
  [
    "/api/line/{accountId}/getPreviousMessagesV2WithRequest/{chatMid}",
    "get",
    {
      op: "getPreviousMessagesV2WithRequest",
      summary: "メッセージ履歴取得（local-first + サーバ同期）",
      description: "LINE: TalkService.getPreviousMessagesV2WithRequest",
      tags: ["messages"],
      params: [
        acc,
        chatMid,
        { name: "limit", in: "query", schema: { type: "integer", default: 30, maximum: 100 } },
        { name: "force", in: "query", schema: { type: "string", enum: ["0", "1"] } },
        { name: "local", in: "query", schema: { type: "string", enum: ["0", "1"] } },
        { name: "beforeMessageId", in: "query", schema: { type: "string" } },
      ],
      responses: {
        "200": {
          description: "Message 配列（降順）",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  messages: {
                    type: "array",
                    items: { $ref: "#/components/schemas/Message" },
                  },
                },
              },
            },
          },
        },
      },
    },
  ],
  [
    "/api/line/{accountId}/messages/{chatMid}/search",
    "get",
    {
      op: "searchMessages",
      summary: "チャット内メッセージ検索",
      description: "ローカルSQLite履歴を検索。正規表現は候補数を制限して実行する",
      tags: ["messages"],
      params: [
        acc,
        chatMid,
        { name: "q", in: "query", required: true, schema: { type: "string", maxLength: 256 } },
        { name: "regex", in: "query", schema: { type: "string", enum: ["0", "1"] } },
      ],
      responses: { "200": jsonRes("検索結果") },
    },
  ],
  [
    "/api/line/{accountId}/messages/{chatMid}/{messageId}",
    "delete",
    {
      op: "deleteRevokedMessage",
      summary: "取消済みメッセージをこの端末から削除",
      description: "Vyline拡張。アカウント・チャット・メッセージ単位のSQLite記録を削除する",
      tags: ["messages"],
      params: [acc, chatMid, pathParam("messageId", "メッセージ ID")],
      responses: {
        "200": okRes(),
        "404": jsonRes("メッセージなし"),
        "409": jsonRes("取消済み以外"),
      },
    },
  ],
  [
    "/api/line/{accountId}/link-preview",
    "post",
    {
      op: "getLinkPreview",
      summary: "URLプレビュー取得",
      description: "Vyline拡張。外部URLから安全に取得したプレビュー",
      tags: ["messages"],
      params: [acc],
      requestBody: body(["url"], { url: { type: "string", maxLength: 2048 } }),
      responses: { "200": jsonRes("URLプレビュー") },
    },
  ],
  [
    "/api/line/{accountId}/link-preview/image/{imageId}",
    "get",
    {
      op: "getLinkPreviewImage",
      summary: "URLプレビュー画像取得",
      description: "Vyline拡張。期限付きキャッシュの画像データ",
      tags: ["messages"],
      params: [acc, pathParam("imageId", "画像キャッシュ ID")],
      responses: { "200": { description: "画像" }, "404": jsonRes("画像なし") },
    },
  ],
  [
    "/api/line/{accountId}/getMessageDelta/{chatMid}",
    "get",
    {
      op: "getMessageDelta",
      summary: "メッセージ差分同期",
      description: "Vyline 拡張。visibility change 時の手動差分同期用",
      tags: ["messages"],
      params: [acc, chatMid],
      responses: { "200": jsonRes("差分") },
    },
  ],
  [
    "/api/line/{accountId}/getMessageHistory/{chatMid}/{messageId}",
    "get",
    {
      op: "getMessageHistory",
      summary: "単一メッセージの詳細履歴",
      description: "Vyline 拡張",
      tags: ["messages"],
      params: [acc, chatMid, pathParam("messageId", "メッセージ ID")],
      responses: { "200": jsonRes("履歴") },
    },
  ],
  [
    "/api/line/{accountId}/sendMessage",
    "post",
    {
      op: "sendMessage",
      summary: "テキスト送信",
      description: "LINE: TalkService.sendMessage（メンションは contentMetadata.MENTION）",
      tags: ["messages"],
      params: [acc],
      requestBody: body(["chatMid", "text"], {
        chatMid: { type: "string" },
        text: { type: "string" },
        relatedMessageId: { type: "string" },
        mute: { type: "boolean" },
      }),
      responses: { "200": jsonRes("送信結果") },
    },
  ],
  [
    "/api/line/{accountId}/e2ee/peer-key/{mid}",
    "get",
    {
      op: "getPeerKeyStatus",
      summary: "相手の TOFU ピン留め公開鍵＋最新の鍵変更記録",
      description:
        "Vyline 拡張 (H2)。受信側で検出した鍵変更の警告バナー表示に使う。LINE RPC は行わず storage のみ読む。",
      tags: ["messages"],
      params: [acc, pathParam("mid", "相手 MID")],
      responses: { "200": jsonRes("ピン＋鍵変更記録") },
    },
  ],
  [
    "/api/line/{accountId}/e2ee/peer-key/accept",
    "post",
    {
      op: "acceptPeerKeyChange",
      summary: "ユーザー確認後の相手新鍵受け入れ",
      description:
        "Vyline 拡張 (H2)。expectedNewFingerprint 付きの場合はサーバから改めて negotiate し、確認したフィンガープリントと一致する場合のみピンを更新する。省略した場合は記録済みの変更を確認済みにするだけ。",
      tags: ["messages"],
      params: [acc],
      requestBody: body(["mid"], {
        mid: { type: "string" },
        expectedNewFingerprint: { type: "string" },
      }),
      responses: { "200": jsonRes("ピン＋鍵変更記録") },
    },
  ],
  [
    "/api/line/{accountId}/edit",
    "post",
    {
      op: "editMessage",
      summary: "メッセージ編集",
      description: "Vyline 拡張",
      tags: ["messages"],
      params: [acc],
      requestBody: body(["chatMid", "messageId", "text"], {
        chatMid: { type: "string" },
        messageId: { type: "string" },
        text: { type: "string" },
      }),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/getEditNotice/{chatMid}",
    "get",
    {
      op: "getEditNotice",
      summary: "編集通知取得",
      description: "Vyline 拡張",
      tags: ["messages"],
      params: [acc, chatMid],
      responses: { "200": jsonRes("編集通知") },
    },
  ],
  [
    "/api/line/{accountId}/unsendMessage",
    "post",
    {
      op: "unsendMessage",
      summary: "メッセージ送信取り消し",
      description: "LINE: TalkService.unsendMessage",
      tags: ["messages"],
      params: [acc],
      requestBody: body(["messageId"], { messageId: { type: "string" } }),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/sendChatChecked",
    "post",
    {
      op: "sendChatChecked",
      summary: "既読送信",
      description: "LINE: TalkService.sendChatChecked",
      tags: ["messages"],
      params: [acc],
      requestBody: body(["chatMid", "messageId"], {
        chatMid: { type: "string" },
        messageId: { type: "string" },
      }),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/read-batch",
    "post",
    {
      op: "markChatsReadBatch",
      summary: "複数チャットを一括既読",
      description: "Vyline 拡張。chatMid と lastMessageId が揃った target のみ処理する",
      tags: ["messages"],
      params: [acc],
      requestBody: body(["targets"], {
        targets: {
          type: "array",
          items: {
            type: "object",
            required: ["chatMid", "lastMessageId"],
            properties: {
              chatMid: { type: "string" },
              lastMessageId: { type: "string" },
            },
          },
        },
      }),
      responses: {
        "200": jsonRes("{ ok, count }"),
        "400": {
          description: "有効な targets がない",
          content: { "application/json": { schema: error } },
        },
      },
    },
  ],
  [
    "/api/line/{accountId}/read-all",
    "post",
    {
      op: "markAllChatsRead",
      summary: "全チャットまたは指定チャットを一括既読",
      description: "Vyline 拡張。body は省略可能",
      tags: ["messages"],
      params: [acc],
      requestBody: {
        required: false,
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: { chatMids: { type: "array", items: { type: "string" } } },
            },
          },
        },
      },
      responses: { "200": jsonRes("{ ok, count }") },
    },
  ],
  [
    "/api/line/{accountId}/getMessageReadRange/{chatMid}",
    "get",
    {
      op: "getMessageReadRange",
      summary: "既読情報取得",
      description: "LINE: TalkService.getMessageReadRange",
      tags: ["messages"],
      params: [acc, chatMid],
      responses: { "200": jsonRes("既読範囲") },
    },
  ],
  [
    "/api/line/{accountId}/messages/{messageId}/react",
    "post",
    {
      op: "reactToMessage",
      summary: "リアクション送信",
      description: "Vyline 拡張。UNDO で取り消し",
      tags: ["messages"],
      params: [acc],
      requestBody: body(["reaction"], {
        reaction: {
          type: "string",
          enum: ["NICE", "LOVE", "FUN", "AMAZING", "SAD", "OMG", "UNDO"],
        },
      }),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/index",
    "post",
    {
      op: "reindexMessages",
      summary: "メッセージ索引再構築",
      description: "Vyline 拡張",
      tags: ["messages"],
      params: [acc],
      responses: { "200": okRes() },
    },
  ],
];
