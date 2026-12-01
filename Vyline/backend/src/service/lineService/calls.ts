/**
 * lineService/calls.ts — 通話。
 * direct call の開始/停止/状態、call route 取得、group call 状態。
 */

import type { CallRoute } from "@vyline/types";
import { pruneTimedCache } from "../pruneTimedCache.js";
import {
  CallNotAllowedError,
  callAllowlistHint,
  isAllowedCallTarget,
} from "../../call/allowlist.js";
import { assertChatUnlocked, log, requireClient, withTimeout } from "./runtime.js";

async function isBotMid(accountId: string, mid: string): Promise<boolean> {
  try {
    const client = requireClient(accountId);
    const contact = await client.base.talk.getContact({ mid });
    const t = String((contact as { type?: string | number })?.type ?? "");
    const u = t.toUpperCase();
    return (
      u.includes("BOT") ||
      u === "8" ||
      u === "PROMOTION_BOT" ||
      Boolean((contact as { buddyDetail?: unknown })?.buddyDetail)
    );
  } catch {
    return false;
  }
}

// ─── Call ──────────────────────────────────────────────────────────────────

function assertDirectCallAllowed(to: string): void {
  if (!isAllowedCallTarget(to)) {
    throw new CallNotAllowedError(callAllowlistHint());
  }
}

/** 1:1 通話開始（DM のみ + Planet/Andromeda フルセッション） */
export async function startDirectCall(
  accountId: string,
  to: string,
  callType: "AUDIO" | "VIDEO" = "AUDIO",
): Promise<import("../../call/callManager.js").CallSessionSnapshot> {
  assertDirectCallAllowed(to);
  await assertChatUnlocked(accountId, to);
  if (await isBotMid(accountId, to)) {
    throw new CallNotAllowedError("BOT / 公式アカウントには通話できません");
  }
  const client = requireClient(accountId);
  const { startManagedCall } = await import("../../call/callManager.js");
  const { getVylineProfile } = await import("../../vyline/profileBridge.js");
  try {
    return await startManagedCall({
      accountId,
      client,
      to,
      kind: callType,
      desktopProfile: getVylineProfile(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("bot") || msg.includes("INVALID_MID")) {
      throw new CallNotAllowedError("BOT / 公式アカウントには通話できません");
    }
    throw err;
  }
}

export async function stopDirectCall(accountId: string, sessionId: string): Promise<void> {
  const { endManagedCallForAccount } = await import("../../call/callManager.js");
  if (!(await endManagedCallForAccount(accountId, sessionId)))
    throw new Error("call session not found");
}

export async function getDirectCallStatus(
  accountId: string,
  sessionId: string,
): Promise<import("../../call/callManager.js").CallSessionSnapshot | null> {
  const { getCallSnapshotForAccount } = await import("../../call/callManager.js");
  return getCallSnapshotForAccount(accountId, sessionId);
}

export async function listDirectCalls(
  accountId: string,
): Promise<import("../../call/callManager.js").CallSessionSnapshot[]> {
  const { listAccountCalls } = await import("../../call/callManager.js");
  return listAccountCalls(accountId);
}

// acquireCallRoute_args:      { to, callType: "AUDIO"|"VIDEO", fromEnvInfo }
// acquireGroupCallRoute_args: { chatMid, mediaType: "AUDIO"|"VIDEO", isInitialHost, capabilities }

/** 1:1 通話ルート確保（デバッグ用。本番発信は startDirectCall） */
export async function acquireCallRoute(
  accountId: string,
  to: string,
  callType: "AUDIO" | "VIDEO" = "AUDIO",
): Promise<CallRoute> {
  assertDirectCallAllowed(to);
  const client = requireClient(accountId);
  const route = await client.call.acquireRoute({ to, callType });
  log.info({ accountId, to, callType }, "1:1 call route acquired");
  return route as unknown as CallRoute;
}

/** グループ通話ルート確保 */
export async function acquireGroupCallRoute(
  accountId: string,
  chatMid: string,
  callType: "AUDIO" | "VIDEO" = "AUDIO",
): Promise<CallRoute> {
  const client = requireClient(accountId);
  const route = await client.call.acquireGroupRoute({
    chatMid,
    mediaType: callType,
    isInitialHost: true,
    capabilities: [],
  } as never);
  log.info({ accountId, chatMid, callType }, "group call route acquired");
  return route as unknown as CallRoute;
}

type GroupCallStatus = {
  online: boolean;
  chatMid: string;
  hostMid?: string;
  memberMids: string[];
  mediaType?: string;
  started?: number;
};

const groupCallStatusCache = new Map<string, { at: number; status: GroupCallStatus }>();

const GROUP_CALL_STATUS_CACHE_MS = 20_000;

const GROUP_CALL_STATUS_CACHE_MAX_SIZE = 512;

const GROUP_CALL_RPC_TIMEOUT_MS = 10_000;

/**
 * グループ通話状態（CallService.getGroupCall）。
 * 失敗・タイムアウト・未通話は online=false を返す（通話中バッジ表示用）。
 */
export async function getGroupCallStatus(
  accountId: string,
  chatMid: string,
): Promise<GroupCallStatus> {
  const key = `${accountId}:${chatMid}`;
  const cached = groupCallStatusCache.get(key);
  if (cached && Date.now() - cached.at < GROUP_CALL_STATUS_CACHE_MS) {
    return cached.status;
  }
  if (cached) groupCallStatusCache.delete(key);
  const client = requireClient(accountId);
  const fallback: GroupCallStatus = {
    online: false,
    chatMid,
    memberMids: [],
  };
  try {
    const res = await withTimeout(
      client.call.getGroupCall(chatMid),
      GROUP_CALL_RPC_TIMEOUT_MS,
      "getGroupCall",
    );
    const gc = (res ?? {}) as {
      online?: boolean;
      chatMid?: string;
      hostMid?: string;
      memberMids?: unknown;
      mediaType?: unknown;
      started?: unknown;
    };
    const status: GroupCallStatus = {
      online: Boolean(gc.online),
      chatMid: String(gc.chatMid ?? chatMid),
      memberMids: Array.isArray(gc.memberMids) ? gc.memberMids.map(String) : [],
    };
    if (gc.hostMid) status.hostMid = String(gc.hostMid);
    if (gc.mediaType != null) status.mediaType = String(gc.mediaType);
    const started = gc.started != null ? Number(gc.started) : Number.NaN;
    if (Number.isFinite(started)) status.started = started;
    const at = Date.now();
    pruneTimedCache(
      groupCallStatusCache,
      (entry) => entry.at + GROUP_CALL_STATUS_CACHE_MS,
      at,
      GROUP_CALL_STATUS_CACHE_MAX_SIZE,
    );
    groupCallStatusCache.set(key, { at, status });
    return status;
  } catch (err) {
    log.debug({ accountId, chatMid, err }, "getGroupCall failed — offline");
    const at = Date.now();
    pruneTimedCache(
      groupCallStatusCache,
      (entry) => entry.at + GROUP_CALL_STATUS_CACHE_MS,
      at,
      GROUP_CALL_STATUS_CACHE_MAX_SIZE,
    );
    groupCallStatusCache.set(key, { at, status: fallback });
    return fallback;
  }
}

/** セッションログアウト時などに通話状態キャッシュを破棄 */
export function clearGroupCallStatus(accountId: string): void {
  for (const key of groupCallStatusCache.keys()) {
    if (key.startsWith(`${accountId}:`)) groupCallStatusCache.delete(key);
  }
}
