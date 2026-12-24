/**
 * api/line/send.ts — api.line の 送信・スタンプ・絵文字・E2EE ピア鍵。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import { request } from "../http.js";
import type { SendResponse, PeerKeyStatusResponse, ApiResult } from "@vyline/types";

export const lineSend = {
  sendMessage: (
    accountId: string,
    chatMid: string,
    text: string,
    opts?: {
      relatedMessageId?: string;
      contentMetadata?: Record<string, string>;
      mute?: boolean;
      allowPlain?: boolean;
    },
  ) =>
    request<SendResponse>("POST", `/line/${accountId}/sendMessage`, {
      chatMid,
      text,
      ...opts,
    }),

  sendMedia: (
    accountId: string,
    chatMid: string,
    dataBase64: string,
    opts?: { mimeType?: string; filename?: string; mediaType?: string; allowPlain?: boolean },
  ) =>
    request<SendResponse>("POST", `/line/${accountId}/send-media`, {
      chatMid,
      dataBase64,
      ...opts,
    }),

  sendMediaBatch: (
    accountId: string,
    chatMid: string,
    items: Array<{
      dataBase64: string;
      mimeType?: string;
      filename?: string;
      mediaType?: string;
    }>,
    opts?: { allowPlain?: boolean },
  ) =>
    request<ApiResult<{ count?: number; e2ee?: boolean }>>(
      "POST",
      `/line/${accountId}/send-media-batch`,
      {
        chatMid,
        items,
        ...opts,
      },
    ),

  sendSticker: (
    accountId: string,
    chatMid: string,
    opts: { packageId: string; stickerId: string; isPremium?: boolean; allowPlain?: boolean },
  ) =>
    request<SendResponse>("POST", `/line/${accountId}/send-sticker`, {
      chatMid,
      ...opts,
    }),

  canCreateCombinationSticker: (accountId: string, packageIds: string[]) =>
    request<{ ok: boolean; canCreate: boolean; usablePackageIds: string[]; error?: string }>(
      "POST",
      `/line/${accountId}/canCreateCombinationSticker`,
      { packageIds },
    ),

  isStickerAvailableForCombinationSticker: (accountId: string, packageId: string) =>
    request<{ ok: boolean; availableForCombinationSticker: boolean; error?: string }>(
      "POST",
      `/line/${accountId}/isStickerAvailableForCombinationSticker`,
      { packageId },
    ),

  createCombinationSticker: (
    accountId: string,
    items: Array<{
      packageId: string;
      stickerId: string;
    }>,
    opts?: { idOfPreviousVersionOfCombinationSticker?: string },
  ) =>
    request<{ ok: boolean; id: string; error?: string }>(
      "POST",
      `/line/${accountId}/createCombinationSticker`,
      opts?.idOfPreviousVersionOfCombinationSticker
        ? {
            items,
            idOfPreviousVersionOfCombinationSticker: opts.idOfPreviousVersionOfCombinationSticker,
          }
        : { items },
    ),

  sendCombinationSticker: (
    accountId: string,
    chatMid: string,
    items: Array<{
      packageId: string;
      stickerId: string;
      x?: number;
      y?: number;
      size?: number;
    }>,
    opts?: { idOfPreviousVersionOfCombinationSticker?: string; allowPlain?: boolean },
  ) =>
    request<SendResponse>("POST", `/line/${accountId}/send-combination-sticker`, {
      chatMid,
      items,
      ...(opts?.idOfPreviousVersionOfCombinationSticker
        ? {
            idOfPreviousVersionOfCombinationSticker: opts.idOfPreviousVersionOfCombinationSticker,
          }
        : {}),
      ...(opts?.allowPlain ? { allowPlain: true } : {}),
    }),

  sendEmoji: (
    accountId: string,
    chatMid: string,
    opts: { packageId: string; sticonId: string; allowPlain?: boolean },
  ) =>
    request<SendResponse>("POST", `/line/${accountId}/send-emoji`, {
      chatMid,
      ...opts,
    }),

  /** 相手の TOFU ピン留め公開鍵＋最新の鍵変更記録 (H2) */
  getPeerKeyStatus: (accountId: string, mid: string) =>
    request<PeerKeyStatusResponse>(
      "GET",
      `/line/${encodeURIComponent(accountId)}/e2ee/peer-key/${encodeURIComponent(mid)}`,
    ),

  /** ユーザー確認後の新鍵受け入れ (確認したフィンガープリント付き) */
  acceptPeerKeyChange: (accountId: string, mid: string, expectedNewFingerprint?: string) =>
    request<PeerKeyStatusResponse>(
      "POST",
      `/line/${encodeURIComponent(accountId)}/e2ee/peer-key/accept`,
      { mid, expectedNewFingerprint },
    ),

  getOwnedStickers: (accountId: string) =>
    request<{
      ok: boolean;
      error?: string;
      premium?: {
        active: boolean;
        planType?: string | number;
        validUntil?: number;
        onFreeTrial?: boolean;
        willExpire?: boolean;
      };
      stickerPacks?: Array<{
        packageId: string;
        name: string;
        type: "sticker" | "emoji";
        tabUrl: string;
        items: Array<{ id: string; url: string; alt?: string; animated?: boolean }>;
      }>;
      emojiPacks?: Array<{
        packageId: string;
        name: string;
        type: "sticker" | "emoji";
        tabUrl: string;
        items: Array<{ id: string; url: string; alt?: string; animated?: boolean }>;
      }>;
    }>("GET", `/line/${accountId}/stickers`),

  stickers: (accountId: string) => lineSend.getOwnedStickers(accountId),
};
