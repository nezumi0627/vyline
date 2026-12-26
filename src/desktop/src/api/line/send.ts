/** api/line/send.ts — api.line の 送信・取消・編集・スタンプ・絵文字・E2EE ピア鍵。 */

import type { InferRequestType } from "hono/client";
import type { e2eeRouter } from "../../../../backend/api/line/e2ee.js";
import type { sendRouter } from "../../../../backend/api/line/send.js";
import { encodeParams, rpc, rpcJson } from "../http.js";

const line = rpc<typeof sendRouter>("/line")[":accountId"];
const peerKey = rpc<typeof e2eeRouter>("/line")[":accountId"].e2ee["peer-key"];

type Json<T> = InferRequestType<T> extends { json: infer J } ? J : never;
type Options<T, K extends string> = Omit<Json<T>, K>;

export const lineSend = {
  sendMessage: (
    accountId: string,
    chatMid: string,
    text: string,
    opts?: Options<typeof line.sendMessage.$post, "chatMid" | "text">,
  ) =>
    rpcJson(
      line.sendMessage.$post({
        param: encodeParams({ accountId }),
        json: { chatMid, text, ...opts },
      }),
    ),

  sendMedia: (
    accountId: string,
    chatMid: string,
    dataBase64: string,
    opts?: Options<(typeof line)["send-media"]["$post"], "chatMid" | "dataBase64">,
  ) =>
    rpcJson(
      line["send-media"].$post({
        param: encodeParams({ accountId }),
        json: { chatMid, dataBase64, ...opts },
      }),
    ),

  sendMediaBatch: (
    accountId: string,
    chatMid: string,
    items: Json<(typeof line)["send-media-batch"]["$post"]>["items"],
    opts?: Options<(typeof line)["send-media-batch"]["$post"], "chatMid" | "items">,
  ) =>
    rpcJson(
      line["send-media-batch"].$post({
        param: encodeParams({ accountId }),
        json: { chatMid, items, ...opts },
      }),
    ),

  sendSticker: (
    accountId: string,
    chatMid: string,
    opts: Options<(typeof line)["send-sticker"]["$post"], "chatMid">,
  ) =>
    rpcJson(
      line["send-sticker"].$post({
        param: encodeParams({ accountId }),
        json: { chatMid, ...opts },
      }),
    ),

  canCreateCombinationSticker: (accountId: string, packageIds: string[]) =>
    rpcJson(
      line.canCreateCombinationSticker.$post({
        param: encodeParams({ accountId }),
        json: { packageIds },
      }),
    ),

  isStickerAvailableForCombinationSticker: (accountId: string, packageId: string) =>
    rpcJson(
      line.isStickerAvailableForCombinationSticker.$post({
        param: encodeParams({ accountId }),
        json: { packageId },
      }),
    ),

  createCombinationSticker: (
    accountId: string,
    items: Array<{ packageId: string; stickerId: string }>,
    opts?: { idOfPreviousVersionOfCombinationSticker?: string },
  ) =>
    rpcJson(
      line.createCombinationSticker.$post({
        param: encodeParams({ accountId }),
        json: {
          items,
          ...(opts?.idOfPreviousVersionOfCombinationSticker
            ? {
                idOfPreviousVersionOfCombinationSticker:
                  opts.idOfPreviousVersionOfCombinationSticker,
              }
            : {}),
        },
      }),
    ),

  sendCombinationSticker: (
    accountId: string,
    chatMid: string,
    items: Json<(typeof line)["send-combination-sticker"]["$post"]>["items"],
    opts?: Options<(typeof line)["send-combination-sticker"]["$post"], "chatMid" | "items">,
  ) =>
    rpcJson(
      line["send-combination-sticker"].$post({
        param: encodeParams({ accountId }),
        json: {
          chatMid,
          items,
          ...(opts?.idOfPreviousVersionOfCombinationSticker
            ? {
                idOfPreviousVersionOfCombinationSticker:
                  opts.idOfPreviousVersionOfCombinationSticker,
              }
            : {}),
          ...(opts?.allowPlain ? { allowPlain: opts.allowPlain } : {}),
        },
      }),
    ),

  sendEmoji: (
    accountId: string,
    chatMid: string,
    opts: Options<(typeof line)["send-emoji"]["$post"], "chatMid">,
  ) =>
    rpcJson(
      line["send-emoji"].$post({
        param: encodeParams({ accountId }),
        json: { chatMid, ...opts },
      }),
    ),

  unsendMessage: (accountId: string, messageId: string) =>
    rpcJson(line.unsendMessage.$post({ param: encodeParams({ accountId }), json: { messageId } })),

  restoreRevokedMessage: (accountId: string, chatMid: string, messageId: string) =>
    rpcJson(
      line.restore.$post({
        param: encodeParams({ accountId }),
        query: { chatMid },
        json: { messageId },
      }),
    ),

  deleteRevokedMessage: (accountId: string, chatMid: string, messageId: string) =>
    rpcJson(
      line.messages[":chatMid"][":messageId"].$delete({
        param: encodeParams({ accountId, chatMid, messageId }),
      }),
    ),

  editMessage: (accountId: string, chatMid: string, messageId: string, text: string) =>
    rpcJson(
      line.edit.$post({ param: encodeParams({ accountId }), json: { chatMid, messageId, text } }),
    ),

  getEditNotice: (accountId: string, chatMid: string) =>
    rpcJson(line.getEditNotice[":chatMid"].$get({ param: encodeParams({ accountId, chatMid }) })),

  getMessageHistory: (accountId: string, chatMid: string, messageId: string) =>
    rpcJson(
      line.getMessageHistory[":chatMid"][":messageId"].$get({
        param: encodeParams({ accountId, chatMid, messageId }),
      }),
    ),

  /** 相手の TOFU ピン留め公開鍵＋最新の鍵変更記録 (H2) */
  getPeerKeyStatus: (accountId: string, mid: string) =>
    rpcJson(peerKey[":mid"].$get({ param: encodeParams({ accountId, mid }) })),

  /** ユーザー確認後の新鍵受け入れ (確認したフィンガープリント付き) */
  acceptPeerKeyChange: (accountId: string, mid: string, expectedNewFingerprint?: string) =>
    rpcJson(
      peerKey.accept.$post({
        param: encodeParams({ accountId }),
        json: { mid, expectedNewFingerprint },
      }),
    ),

  getOwnedStickers: (accountId: string) =>
    rpcJson(line.stickers.$get({ param: encodeParams({ accountId }) })),

  stickers: (accountId: string) => lineSend.getOwnedStickers(accountId),
};
