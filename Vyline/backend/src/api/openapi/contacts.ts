/** openapi/contacts.ts — contacts ルート（openapi.line.ts から分割。順序・内容は変更なし）。 */

import type { Method, OpSpec } from "./helpers.js";
import { acc, pathParam, jsonRes, okRes, body } from "./helpers.js";

export const contactsRoutes: Array<[string, Method, OpSpec]> = [
  // ── contacts ────────────────────────────────────────────
  [
    "/api/line/{accountId}/getContact/{targetMid}",
    "get",
    {
      op: "getContact",
      summary: "連絡先プロフィール取得",
      description: "LINE: getContactsV3（u*）/ getChat（c*/r*）",
      tags: ["contacts"],
      params: [acc, pathParam("targetMid", "対象ユーザー / チャット MID")],
      responses: { "200": jsonRes("連絡先情報") },
    },
  ],
  [
    "/api/line/{accountId}/contacts/{mid}/add",
    "post",
    {
      op: "addFriendByMid",
      summary: "MIDから友だち追加",
      description: "LINE: RelationService.addFriendByMid",
      tags: ["contacts"],
      params: [acc, pathParam("mid", "対象ユーザー MID")],
      requestBody: body([], { reference: { type: "string" } }),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/updateContactSetting/{mid}",
    "patch",
    {
      op: "updateContactSetting",
      summary: "連絡先の表示名 override を更新",
      description:
        "LINE: TalkService.updateContactSetting。未指定は null として override を解除する",
      tags: ["contacts"],
      params: [acc, pathParam("mid", "対象 MID")],
      requestBody: body([], {
        displayNameOverride: { type: ["string", "null"] },
      }),
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/getCommonGroupIds/{targetMid}",
    "get",
    {
      op: "getCommonGroupIds",
      summary: "共通グループ一覧取得",
      description: "LINE: getCommonGroupIds",
      tags: ["contacts"],
      params: [acc, pathParam("targetMid", "対象ユーザー MID")],
      responses: { "200": jsonRes("グループ配列") },
    },
  ],
  [
    "/api/line/{accountId}/blockContact/{mid}",
    "post",
    {
      op: "blockContact",
      summary: "ブロック",
      description: "LINE: blockContact",
      tags: ["contacts"],
      params: [
        acc,
        pathParam("mid", "対象 MID"),
        { name: "sqliteDiffSync", in: "query", schema: { type: "string", enum: ["0", "1"] } },
      ],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/unblockContact/{mid}",
    "delete",
    {
      op: "unblockContact",
      summary: "ブロック解除",
      description: "LINE: unblockContact",
      tags: ["contacts"],
      params: [
        acc,
        pathParam("mid", "対象 MID"),
        { name: "sqliteDiffSync", in: "query", schema: { type: "string", enum: ["0", "1"] } },
      ],
      responses: { "200": okRes() },
    },
  ],
  [
    "/api/line/{accountId}/getBlockedContactIds",
    "get",
    {
      op: "getBlockedContactIds",
      summary: "ブロックリスト取得",
      description: "キャッシュ + background キュー付き（504 回避）",
      tags: ["contacts"],
      params: [
        acc,
        { name: "sqliteDiffSync", in: "query", schema: { type: "string", enum: ["0", "1"] } },
      ],
      responses: { "200": jsonRes("ブロック済み配列") },
    },
  ],
  [
    "/api/line/{accountId}/block-verification",
    "post",
    {
      op: "verifyFriendBlockStatus",
      summary: "友だちのブロック状態確認（Beta）",
      description:
        "現在の非公式友だちとLINEのブロックリストを突合する。メッセージ/スタンプ送信による確認は行わない。body.mid指定時は1人のみ、未指定時は全員（2分間隔）。",
      tags: ["contacts"],
      params: [acc],
      requestBody: {
        required: false,
        content: { "application/json": { schema: { type: "object" } } },
      },
      responses: { "200": jsonRes("ブロック状態配列") },
    },
  ],
];
