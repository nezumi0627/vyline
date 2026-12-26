/** api/line/call.ts — api.line の 通話。 */

import type { CallType } from "@vyline/types";
import type { callRouter } from "../../../../backend/api/line/call.js";
import { encodeParams, rpc, rpcJson } from "../http.js";

const call = rpc<typeof callRouter>("/line")[":accountId"].call;

export const lineCall = {
  call: (accountId: string, to: string, callType: CallType = "AUDIO") =>
    rpcJson(
      call.$post({ param: encodeParams({ accountId }), json: { to, callType, kind: "direct" } }),
    ),

  callStart: (accountId: string, to: string, callType: CallType = "AUDIO") =>
    rpcJson(call.start.$post({ param: encodeParams({ accountId }), json: { to, callType } })),

  callEnd: (accountId: string, sessionId: string) =>
    rpcJson(call.end.$post({ param: encodeParams({ accountId }), json: { sessionId } })),

  callStatus: (accountId: string, sessionId: string) =>
    rpcJson(call.status.$get({ param: encodeParams({ accountId }), query: { sessionId } })),

  callActive: (accountId: string) =>
    rpcJson(call.active.$get({ param: encodeParams({ accountId }) })),

  groupCall: (accountId: string, chatMid: string, callType: CallType = "AUDIO") =>
    rpcJson(
      call.$post({
        param: encodeParams({ accountId }),
        json: { chatMid, callType, kind: "group" },
      }),
    ),

  groupCallStatus: (accountId: string, chatMid: string) =>
    rpcJson(call["group-status"].$get({ param: encodeParams({ accountId }), query: { chatMid } })),
};
