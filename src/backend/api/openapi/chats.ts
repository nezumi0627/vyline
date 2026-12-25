/** openapi/chats.ts — chats ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, chatMid, ok, error, jsonRes, okRes, body, binaryBody } from "./helpers.js";

export const chatsRoutes: Array<[string, Method, OpSpec]> = [
  // ── chats ───────────────────────────────────────────────
  [
    "/api/line/{accountId}/getMessageBoxes",
    "get",
    {
      op: "getMessageBoxes",
      summary: "チャット一覧取得",
      description: "LINE: TalkService.getMessageBoxes",
      tags: ["chats"],
      params: [acc],
      responses: { "200": jsonRes("Chat 配列") },
    },
  ],
  [
    "/api/line/{accountId}/chat-locks",
    "get",
    {
      op: "getChatLocks",
      summary: "送信保護対象チャット一覧を取得",
      description: "Vyline 拡張。誤送信防止用のローカル設定",
      tags: ["chats"],
      params: [acc],
      responses: { "200": jsonRes("{ ok, chatMids }") },
    },
  ],
  [
    "/api/line/{accountId}/chat-locks/{chatMid}",
    "put",
    {
      op: "setChatLock",
      summary: "チャットの送信保護状態を更新",
      description: "Vyline 拡張。locked は必須 boolean",
      tags: ["chats"],
      params: [acc, chatMid],
      requestBody: body(["locked"], { locked: { type: "boolean" } }),
      responses: {
        "200": jsonRes("{ ok, locked, chatMids }"),
        "400": {
          description: "locked が boolean ではない",
          content: { "application/json": { schema: error } },
        },
      },
    },
  ],
  [
    "/api/line/{accountId}/chatdb/rebuild",
    "post",
    {
      op: "rebuildChatDatabase",
      summary: "ローカルチャット DB を再構築",
      description: "Vyline 拡張。復元・同期混在後の時系列と最新チャット要約を正規化する",
      tags: ["chats"],
      params: [acc],
      responses: { "200": jsonRes("再構築結果") },
    },
  ],
  [
    "/api/line/{accountId}/createChat",
    "post",
    {
      op: "createChat",
      summary: "グループ作成",
      description: "LINE: createChatV2",
      tags: ["chats"],
      params: [acc],
      requestBody: body(
        ["name", "memberMids"],
        {
          name: { type: "string" },
          memberMids: { type: "array", items: { type: "string" } },
          forbidUnbanOption: { type: "boolean" },
        },
        "forbidUnbanOption はグループ作成禁止解除オプション（自己責任）",
      ),
      responses: { "200": jsonRes("作成結果") },
    },
  ],
  [
    "/api/line/{accountId}/getChatMembers/{chatMid}",
    "get",
    {
      op: "getChatMembers",
      summary: "チャットメンバー一覧取得",
      tags: ["chats"],
      params: [acc, chatMid],
      responses: { "200": jsonRes("メンバー配列") },
    },
  ],
  [
    "/api/line/{accountId}/inviteIntoChat/{chatMid}",
    "post",
    {
      op: "inviteIntoChat",
      summary: "グループ招待",
      description: "LINE: inviteIntoChat / inviteIntoGroup",
      tags: ["chats"],
      params: [acc, chatMid],
      requestBody: body(["memberMids"], {
        memberMids: { type: "array", items: { type: "string" } },
      }),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/chats/{chatMid}",
    "patch",
    {
      op: "updateChat",
      summary: "チャット名を更新",
      description: "LINE: TalkService.updateChat (NAME)",
      tags: ["chats"],
      params: [acc, chatMid],
      requestBody: body(["name"], { name: { type: "string", minLength: 1 } }),
      responses: {
        "200": okRes(),
        "400": { description: "name が空", content: { "application/json": { schema: error } } },
      },
    },
  ],
  [
    "/api/line/{accountId}/chats/{chatMid}/chatbar",
    "get",
    {
      op: "getBuddyChatBar",
      summary: "公式アカウントのチャットバー（リッチメニュー）取得",
      description:
        "LINE: BuddyService.getBuddyChatBarV2（前段に getBuddyDetailWithPersonal で richMenuId を取得）。取得失敗時は chatBar を null で返すベストエフォート",
      tags: ["chats"],
      params: [acc, chatMid],
      responses: { "200": jsonRes("チャットバー情報") },
    },
  ],
  [
    "/api/line/{accountId}/chats/{chatMid}/leave",
    "post",
    {
      op: "leaveChat",
      summary: "グループ退室",
      description: "LINE: leaveGroup / leaveRoom",
      tags: ["chats"],
      params: [acc, chatMid],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/chats/{chatMid}/picture",
    "post",
    {
      op: "updateChatPicture",
      summary: "グループ画像更新",
      description: "LINE: updateChat (PICTURE_STATUS) + OBS アップロード",
      tags: ["chats"],
      params: [acc, chatMid],
      requestBody: binaryBody("画像バイナリ（最大16MiB）", "image/*"),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/export/{chatMid}",
    "get",
    {
      op: "exportChat",
      summary: "チャットエクスポート",
      description: "Vyline 拡張",
      tags: ["chats"],
      params: [acc, chatMid],
      responses: { "200": jsonRes("エクスポートデータ") },
    },
  ],
];
