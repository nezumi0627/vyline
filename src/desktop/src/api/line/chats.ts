/**
 * api/line/chats.ts — api.line の チャット・メッセージ読取。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import { authHeaders, BASE, request, requestBlobGet } from "../http.js";
import type {
  ProfileResponse,
  ChatsResponse,
  BootstrapResponse,
  MessagesResponse,
  Message,
} from "@vyline/types";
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

export const lineChats = {
  getProfile: (accountId: string) =>
    request<ProfileResponse>("GET", `/line/${accountId}/getProfile`),

  bootstrap: (accountId: string) =>
    request<BootstrapResponse>("GET", `/line/${accountId}/bootstrap`),

  getMessageBoxes: (
    accountId: string,
    opts?: { light?: boolean; refresh?: boolean; force?: boolean },
  ) => {
    const q = new URLSearchParams();
    if (opts?.light) q.set("light", "1");
    if (opts?.refresh) q.set("refresh", "1");
    if (opts?.force) q.set("force", "1");
    const qs = q.toString();
    return request<ChatsResponse>("GET", `/line/${accountId}/getMessageBoxes${qs ? `?${qs}` : ""}`);
  },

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
  ) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (opts?.beforeMessageId) q.set("beforeMessageId", opts.beforeMessageId);
    if (opts?.beforeDeliveredTime != null) {
      q.set("beforeDeliveredTime", String(opts.beforeDeliveredTime));
    }
    if (opts?.force) q.set("force", "1");
    if (opts?.local) q.set("local", "1");
    return request<MessagesResponse>(
      "GET",
      `/line/${accountId}/getPreviousMessagesV2WithRequest/${encodeURIComponent(chatMid)}?${q}`,
    );
  },

  searchMessages: (accountId: string, chatMid: string, query: string, regex = false) => {
    const params = new URLSearchParams({ q: query });
    if (regex) params.set("regex", "1");
    return request<{ ok: boolean; messages: Message[]; truncated: boolean }>(
      "GET",
      `/line/${encodeURIComponent(accountId)}/messages/${encodeURIComponent(chatMid)}/search?${params}`,
    );
  },

  linkPreview: (accountId: string, url: string) =>
    request<{
      ok: boolean;
      preview: {
        url: string;
        title: string;
        description: string;
        site: string;
        imageId?: string;
      } | null;
    }>("POST", `/line/${encodeURIComponent(accountId)}/link-preview`, { url }),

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
