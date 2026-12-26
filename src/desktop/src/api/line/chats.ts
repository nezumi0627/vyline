/**
 * api/line/chats.ts — api.line の チャット・メッセージ読取。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import type { InferResponseType } from "hono/client";
import type { bootstrapRouter } from "../../../../backend/api/line/bootstrap.js";
import type { manageRouter } from "../../../../backend/api/line/manage.js";
import type { squareRouter } from "../../../../backend/api/line/square.js";
import { authHeaders, BASE, encodeParams, requestBlobGet, rpc, rpcJson } from "../http.js";
import { downloadBlob } from "../../utils/clipboard.js";

const line = rpc<typeof bootstrapRouter>("/line")[":accountId"];
const linkPreview = rpc<typeof squareRouter>("/line")[":accountId"]["link-preview"];
const chatbar = rpc<typeof manageRouter>("/line")[":accountId"].chats[":chatMid"].chatbar;

/** 公式アカウントのチャットバー（リッチメニュー）。 */
export type ChatBar = NonNullable<
  Extract<InferResponseType<typeof chatbar.$get>, { ok: true }>["chatBar"]
>;
export type ChatBarItem = ChatBar["barItems"][number];

export const lineChats = {
  getProfile: (accountId: string) =>
    rpcJson(line.getProfile.$get({ param: encodeParams({ accountId }) })),

  bootstrap: (accountId: string) =>
    rpcJson(line.bootstrap.$get({ param: encodeParams({ accountId }) })),

  getMessageBoxes: (
    accountId: string,
    opts?: { light?: boolean; refresh?: boolean; force?: boolean },
  ) =>
    rpcJson(
      line.getMessageBoxes.$get({
        param: encodeParams({ accountId }),
        query: {
          light: opts?.light ? "1" : undefined,
          refresh: opts?.refresh ? "1" : undefined,
          force: opts?.force ? "1" : undefined,
        },
      }),
    ),

  /** 公式アカウントのチャットバー（リッチメニュー）を取得する。 */
  getChatBar: (accountId: string, chatMid: string) =>
    rpcJson(chatbar.$get({ param: encodeParams({ accountId, chatMid }) })),

  getPreviousMessagesV2WithRequest: (
    accountId: string,
    chatMid: string,
    limit = 30,
    opts?: {
      beforeMessageId?: string;
      beforeDeliveredTime?: number;
      force?: boolean;
      local?: boolean;
    },
  ) =>
    rpcJson(
      line.getPreviousMessagesV2WithRequest[":chatMid"].$get({
        param: encodeParams({ accountId, chatMid }),
        query: {
          limit: String(limit),
          beforeMessageId: opts?.beforeMessageId || undefined,
          beforeDeliveredTime: opts?.beforeDeliveredTime?.toString(),
          force: opts?.force ? "1" : undefined,
          local: opts?.local ? "1" : undefined,
        },
      }),
    ),

  searchMessages: (accountId: string, chatMid: string, query: string, regex = false) =>
    rpcJson(
      line.messages[":chatMid"].search.$get({
        param: encodeParams({ accountId, chatMid }),
        query: { q: query, regex: regex ? "1" : undefined },
      }),
    ),

  linkPreview: (accountId: string, url: string) =>
    rpcJson(linkPreview.$post({ param: encodeParams({ accountId }), json: { url } })),

  linkPreviewImage: (accountId: string, imageId: string) =>
    requestBlobGet(
      `/line/${encodeURIComponent(accountId)}/link-preview/image/${encodeURIComponent(imageId)}`,
    ),

  /** チャット履歴を JSON / TXT でダウンロード（復号済み） */
  exportChat: async (accountId: string, chatMid: string, format: "json" | "txt" = "json") => {
    const res = await fetch(
      `${BASE}/line/${accountId}/export/${encodeURIComponent(chatMid)}?format=${format}`,
      { headers: authHeaders() },
    );
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(err?.error ?? `export failed (${res.status})`);
    }
    const blob = await res.blob();
    const disposition = res.headers.get("Content-Disposition") ?? "";
    const match = /filename="([^"]+)"/.exec(disposition);
    const filename = match?.[1] ?? `vyline-export.${format}`;
    downloadBlob(blob, filename);
  },
};
