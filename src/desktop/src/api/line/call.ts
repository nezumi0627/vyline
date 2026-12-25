/**
 * api/line/call.ts — api.line の 通話。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import { request } from "../http.js";
import type {
  CallRouteResponse,
  CallStartResponse,
  CallStatusResponse,
  CallActiveResponse,
  CallType,
} from "@vyline/types";

export const lineCall = {
  call: (accountId: string, to: string, callType: "AUDIO" | "VIDEO" = "AUDIO") =>
    request<CallRouteResponse>("POST", `/line/${accountId}/call`, {
      to,
      callType,
      kind: "direct",
    }),

  callStart: (accountId: string, to: string, callType: CallType = "AUDIO") =>
    request<CallStartResponse>("POST", `/line/${accountId}/call/start`, { to, callType }),

  callEnd: (accountId: string, sessionId: string) =>
    request<{ ok: boolean; error?: string }>("POST", `/line/${accountId}/call/end`, {
      sessionId,
    }),

  callStatus: (accountId: string, sessionId: string) =>
    request<CallStatusResponse>(
      "GET",
      `/line/${accountId}/call/status?sessionId=${encodeURIComponent(sessionId)}`,
    ),

  callActive: (accountId: string) =>
    request<CallActiveResponse>("GET", `/line/${accountId}/call/active`),

  groupCall: (accountId: string, chatMid: string, callType: "AUDIO" | "VIDEO" = "AUDIO") =>
    request<CallRouteResponse>("POST", `/line/${accountId}/call`, {
      chatMid,
      callType,
      kind: "group",
    }),

  groupCallStatus: (accountId: string, chatMid: string) =>
    request<{
      ok: boolean;
      online?: boolean;
      chatMid?: string;
      hostMid?: string;
      memberMids?: string[];
      mediaType?: string;
      error?: string;
    }>("GET", `/line/${accountId}/call/group-status?chatMid=${encodeURIComponent(chatMid)}`),
};
