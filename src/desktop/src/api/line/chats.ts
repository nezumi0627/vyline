/**
 * api/line/chats.ts — api.line の チャット・メッセージ読取。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import type { bootstrapRouter } from "../../../../backend/api/line/bootstrap.js";
import type { squareRouter } from "../../../../backend/api/line/square.js";
import { authHeaders, BASE, encodeParams, request, requestBlobGet, rpc, rpcJson } from "../http.js";
import { downloadBlob } from "../../utils/clipboard.js";

/** 公式アカウントのチャットバー（リッチメニュー）取得の返り値。 */
export interface ChatBarWebItem {
  label: string;
  url: string;
}
export interface ChatBarRichItem {
  label: string;
  body: string;
  selected: boolean;
}
export interface ChatBarWidgetItem {
  label: string;
  widgets: Array<{ label?: string; [key: string]: unknown }>;
  selected: boolean;
}
/** チャットバーの 1 項目。rich・web・widgetList のいずれか 1 つだけ入る。 */
export interface ChatBarItem {
  rich?: ChatBarRichItem;
  web?: ChatBarWebItem;
  widgetList?: ChatBarWidgetItem;
}
export interface ChatBar {
  barItems: ChatBarItem[];
}
export interface ChatBarResponse {
  ok: boolean;
  showRichMenu: boolean;
  richMenuId: string | null;
  chatBar: ChatBar | null;
}

const line = rpc<typeof bootstrapRouter>("/line")[":accountId"];
const linkPreview = rpc<typeof squareRouter>("/line")[":accountId"]["link-preview"];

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
    request<ChatBarResponse>(
      "GET",
      `/line/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatMid)}/chatbar`,
    ),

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
