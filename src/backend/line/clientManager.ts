/**
 * clientManager.ts
 *
 * Vyline クライアントのライフサイクル管理。
 * LINE Desktop 互換 identity は VylineUpdater が供給する。
 */

import {
  loginWithEmail as vylineLoginEmail,
  loginWithQR as vylineLoginQR,
  loginWithToken as vylineLoginToken,
  loginWithStoredRefreshToken as vylineLoginStoredRefreshToken,
  resolveDeviceMode,
  kicksOfficialDesktop,
  patchGroupKeyLookup,
  type VylineClient,
} from "@vyline-dev/protocol";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { childLogger } from "../logger.js";
import {
  saveToken,
  getToken,
  hasSavedSession,
  storagePathForAccount,
  loadTokens,
  deleteAccountProtocolData,
  waitForCredentialMutations,
  credentialDeletionGenerationFor,
  updateSessionMeta,
  getProtocolTokenState,
} from "../storage/tokenStore.js";
import { ProtocolSqliteStorage } from "../storage/protocolSqliteStorage.js";
import { getVylineProfile } from "../vyline/profileBridge.js";
import { releaseAccountChatCache } from "../storage/chatStore.js";
import { releaseMediaStorageCache } from "../storage/mediaStorage.js";
import { releaseAccountMessageLog } from "../storage/messageLog.js";
import { releaseAccountChatLocks } from "../storage/chatLockStore.js";
import { closeSquareStore } from "../storage/squareStore.js";
import { loadAccountSettings } from "../service/accountSettingsService.js";
import { appendDiagnostic } from "../service/diagnosticsService.js";
import { resetAgentISession } from "../service/agentIService.js";
import { endManagedCallsForAccount } from "../call/callManager.js";
import { resetIncomingCalls } from "../call/incomingCallRegistry.js";
import {
  attachE2EEKeyEventListeners,
  clearE2EEKeyEvents,
  type E2EEKeyEventEmitter,
} from "./e2eeKeyEvents.js";
import {
  extractLineAlertMessage,
  extractLineErrorDetails,
  isLineSessionInvalidError,
} from "./sessionErrors.js";

const log = childLogger("clientManager");
const TOKEN_REFRESH_CHECK_INTERVAL_MS = 60 * 1000;
const TOKEN_REFRESH_RETRY_BACKOFF_MS = 5 * 60 * 1000;
const DEFAULT_TOKEN_REFRESH_LEAD_SEC = 7 * 24 * 60 * 60;
const ANDROIDSECONDARY_TOKEN_REFRESH_LEAD_SEC = 30 * 60;
const MIN_TOKEN_REFRESH_LEAD_SEC = 5 * 60;
const MAX_TOKEN_REFRESH_LEAD_SEC = 30 * 24 * 60 * 60;
const SESSION_READY_RETRY_DELAYS_MS = [0, 250, 750] as const;

async function tokenRefreshLeadSeconds(accountId: string, deviceMode?: string): Promise<number> {
  if (
    String(deviceMode ?? "")
      .trim()
      .toUpperCase() === "ANDROIDSECONDARY"
  ) {
    return ANDROIDSECONDARY_TOKEN_REFRESH_LEAD_SEC;
  }
  const entry = await getToken(accountId);
  if (
    String(entry?.deviceMode ?? "")
      .trim()
      .toUpperCase() === "ANDROIDSECONDARY"
  ) {
    return ANDROIDSECONDARY_TOKEN_REFRESH_LEAD_SEC;
  }
  if (!entry?.mid) return DEFAULT_TOKEN_REFRESH_LEAD_SEC;
  const configured = (await loadAccountSettings(entry.mid)).auth.tokenRefreshLeadSeconds;
  if (!Number.isFinite(configured)) return DEFAULT_TOKEN_REFRESH_LEAD_SEC;
  return Math.min(MAX_TOKEN_REFRESH_LEAD_SEC, Math.max(MIN_TOKEN_REFRESH_LEAD_SEC, configured));
}

function deviceLogFields() {
  const device = resolveDeviceMode();
  return {
    device,
    kicksOfficialDesktop: kicksOfficialDesktop(device),
  };
}

interface ManagedClient {
  client: VylineClient;
  accountId: string;
  qrUrl: string | null;
  qrExpired: boolean;
  qrError: string | null;
  pincode: string | null;
  loggedInAt: number | null;
}

const clients = new Map<string, ManagedClient>();
const tokenRestoreInflight = new Map<string, Promise<VylineClient>>();
let initialSessionRestore: Promise<void> | null = null;
const contentClients = new Map<string, Promise<VylineClient>>();
const contentQrState = new Map<
  string,
  { url: string | null; expired: boolean; pincode: string | null; inProgress: boolean }
>();
const contentTokenId = (accountId: string) => `${accountId}:content`;
const opsListenerStartTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** アカウントごとの fetchOps カーソル（revision ベース）。永続化ファイルが正本。 */
export type OpsRevisionCursor = {
  revision: number | bigint;
  globalRev: number | bigint;
  individualRev: number | bigint;
};

const EMPTY_OPS_CURSOR: OpsRevisionCursor = { revision: 0, globalRev: 0, individualRev: 0 };
const opsRevision = new Map<string, OpsRevisionCursor>();
const opsRevisionLoads = new Map<string, Promise<OpsRevisionCursor>>();
const opsRevisionWrites = new Map<string, Promise<void>>();

function maxCursorValue(a: number | bigint, b: number | bigint): number | bigint {
  return BigInt(a) >= BigInt(b) ? a : b;
}

function opsCursorPath(accountId: string): string {
  return `${storagePathForAccount(accountId)}.ops-cursor.json`;
}

function cursorValueToJson(value: number | bigint): string {
  return String(value);
}

function cursorValueFromJson(value: unknown): number | bigint {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = BigInt(value);
    return parsed <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(parsed) : parsed;
  }
  throw new Error("invalid ops cursor value");
}

export async function loadOpsRevisionCursor(accountId: string): Promise<OpsRevisionCursor> {
  const cached = opsRevision.get(accountId);
  if (cached) return { ...cached };
  const pending = opsRevisionLoads.get(accountId);
  if (pending) return { ...(await pending) };

  const load = (async () => {
    try {
      const parsed = JSON.parse(await readFile(opsCursorPath(accountId), "utf8")) as Record<
        string,
        unknown
      >;
      const cursor = {
        revision: cursorValueFromJson(parsed.revision),
        globalRev: cursorValueFromJson(parsed.globalRev),
        individualRev: cursorValueFromJson(parsed.individualRev),
      };
      opsRevision.set(accountId, cursor);
      return cursor;
    } catch (error) {
      // A missing/corrupt cursor is safe to recover from: replay from zero is
      // preferable to skipping events. The operation handlers are idempotent.
      log.warn({ accountId, error }, "ops cursor unavailable; replaying from zero");
      const cursor = { ...EMPTY_OPS_CURSOR };
      opsRevision.set(accountId, cursor);
      return cursor;
    }
  })();
  opsRevisionLoads.set(accountId, load);
  try {
    return { ...(await load) };
  } finally {
    if (opsRevisionLoads.get(accountId) === load) opsRevisionLoads.delete(accountId);
  }
}

export async function persistOpsRevisionCursor(
  accountId: string,
  cursor: OpsRevisionCursor,
): Promise<void> {
  const path = opsCursorPath(accountId);
  const temporary = `${path}.${randomUUID()}.tmp`;
  const previous = opsRevisionWrites.get(accountId) ?? Promise.resolve();
  const write = previous
    .catch(() => undefined)
    .then(async () => {
      await mkdir(dirname(path), { recursive: true });
      let durable = { ...EMPTY_OPS_CURSOR };
      try {
        const parsed = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
        durable = {
          revision: cursorValueFromJson(parsed.revision),
          globalRev: cursorValueFromJson(parsed.globalRev),
          individualRev: cursorValueFromJson(parsed.individualRev),
        };
      } catch {
        // Missing or corrupt state is safely replaced by the new snapshot.
      }
      const monotonic: OpsRevisionCursor = {
        revision: maxCursorValue(durable.revision, cursor.revision),
        globalRev: maxCursorValue(durable.globalRev, cursor.globalRev),
        individualRev: maxCursorValue(durable.individualRev, cursor.individualRev),
      };
      try {
        await writeFile(
          temporary,
          JSON.stringify({
            version: 1,
            revision: cursorValueToJson(monotonic.revision),
            globalRev: cursorValueToJson(monotonic.globalRev),
            individualRev: cursorValueToJson(monotonic.individualRev),
            savedAt: new Date().toISOString(),
          }),
          "utf8",
        );
        await rename(temporary, path);
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
    });
  opsRevisionWrites.set(accountId, write);
  try {
    await write;
  } finally {
    if (opsRevisionWrites.get(accountId) === write) opsRevisionWrites.delete(accountId);
  }
}

/** 同期レスポンスから次のカーソルを作る。呼び出し側が処理成功後に適用する。 */
export function nextOpsRevisionCursor(
  current: OpsRevisionCursor,
  response: {
    fullSyncResponse?: { nextRevision?: number | bigint } | null;
    operationResponse?: {
      globalEvents?: { lastRevision?: number | bigint } | null;
      individualEvents?: { lastRevision?: number | bigint } | null;
      operations?: Array<{ revision?: number | bigint }>;
    } | null;
  },
): OpsRevisionCursor {
  const next = { ...current };
  const fullSyncRevision = response.fullSyncResponse?.nextRevision;
  if (fullSyncRevision != null) next.revision = fullSyncRevision;
  const operationResponse = response.operationResponse;
  const globalRevision = operationResponse?.globalEvents?.lastRevision;
  if (globalRevision != null) next.globalRev = globalRevision;
  const individualRevision = operationResponse?.individualEvents?.lastRevision;
  if (individualRevision != null) next.individualRev = individualRevision;
  const lastRevision = operationResponse?.operations?.at(-1)?.revision;
  if (lastRevision != null) next.revision = lastRevision;
  return next;
}

/** Operation処理が成功した場合だけ、同期カーソルを永続化して適用する。 */
export async function processAndCommitOpsRevision(
  accountId: string,
  current: OpsRevisionCursor,
  response: Parameters<typeof nextOpsRevisionCursor>[1],
  process: () => Promise<void>,
  canCommit: () => boolean = () => true,
): Promise<OpsRevisionCursor> {
  const next = nextOpsRevisionCursor(current, response);
  await process();
  if (!canCommit()) return current;
  await persistOpsRevisionCursor(accountId, next);
  if (!canCommit()) return current;
  const committed = opsRevision.get(accountId) ?? current;
  const merged = {
    revision: maxCursorValue(committed.revision, next.revision),
    globalRev: maxCursorValue(committed.globalRev, next.globalRev),
    individualRev: maxCursorValue(committed.individualRev, next.individualRev),
  };
  opsRevision.set(accountId, merged);
  return merged;
}

/** fetchOps ループの AbortController */
const opsAbortByAccount = new Map<string, AbortController>();

/** バックグラウンド RPC 用（poll / 既読）。送信はキューに入れない */
const talkRpcBackground = new Map<string, Promise<unknown>>();
/** 履歴取得の直列化（Desktop 準拠: push は維持したまま /S4 RPC を実行） */
const talkFetchGate = new Map<string, { chain: Promise<unknown>; depth: number }>();

export function enqueueTalkRpcBackground<T>(accountId: string, work: () => Promise<T>): Promise<T> {
  const prev = talkRpcBackground.get(accountId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(work);
  talkRpcBackground.set(accountId, next);
  return next.finally(() => {
    if (talkRpcBackground.get(accountId) === next) talkRpcBackground.delete(accountId);
  });
}

/** 送信など — Desktop 同様 Push を維持したまま即実行 */
export function runTalkRpcImmediate<T>(accountId: string, work: () => Promise<T>): Promise<T> {
  void accountId;
  return work();
}

/**
 * 送信の直列化。連続送信で共有 H2 セッション上に同時リクエストが乗り
 * 1 通目が ECONNRESET で落ちる問題を防ぐ（Desktop も送信は直列化する）。
 * 固まった送信が「送信中…」のまま残らないよう打ち切る。打ち切りは応答を
 * 504 (deliveryStatus: unknown) に変えるだけで、実 RPC は protocol 側の
 * AbortSignal (30s) まで継続する。回線混雑時は RPC が 15s を超えて完了
 * することも実測されたため、応答の打ち切りは 25s に広げて「結果不明」の
 * 誤判定を減らす。
 */
const sendQueue = new Map<string, Promise<unknown>>();
const SEND_TIMEOUT_MS = Number(process.env.VYLINE_SEND_TIMEOUT_MS ?? 25_000);

export function runSendRpc<T>(
  accountId: string,
  work: () => Promise<T>,
  opts?: { timeoutMs?: number },
): Promise<T> {
  const timeoutMs = opts?.timeoutMs ?? SEND_TIMEOUT_MS;
  const prev = sendQueue.get(accountId) ?? Promise.resolve();
  // キューは「タイムアウト race」ではなく work そのもので保持する。
  // タイムアウトで reject されても work は H2 セッションを使い続けるため、
  // 次の送信が並行すると ECONNRESET 等で連続失敗するのを防ぐ。
  const started = prev.catch(() => undefined).then(() => work());
  sendQueue.set(accountId, started);
  let responseTimedOut = false;
  // race に負けた後も work は継続する。その最終結果（遅れて届いた/失敗した）
  // を必ずログに残す。以前はここが無音で、504 の後に実際に届いたかどうかを
  // サーバー側から追跡できなかった。
  started.then(
    () => {
      if (responseTimedOut) {
        log.info({ accountId }, "send rpc settled after response timeout (delivered)");
      }
    },
    (err) => {
      if (responseTimedOut) {
        log.warn(
          { accountId, err: err instanceof Error ? err.message : String(err) },
          "send rpc failed after response timeout (not delivered)",
        );
      }
    },
  );
  const raced = Promise.race([
    started,
    new Promise<T>((_, reject) => {
      setTimeout(() => {
        responseTimedOut = true;
        reject(new Error(`send timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    }),
  ]);
  return raced.finally(() => {
    if (sendQueue.get(accountId) === started) sendQueue.delete(accountId);
  });
}

/**
 * 履歴取得 — 同時呼び出しを直列化する（Desktop 準拠: Push は中断しない）。
 */
export function runTalkFetchUrgent<T>(accountId: string, work: () => Promise<T>): Promise<T> {
  const gate = talkFetchGate.get(accountId) ?? { chain: Promise.resolve(), depth: 0 };
  talkFetchGate.set(accountId, gate);

  const run = async (): Promise<T> => {
    gate.depth += 1;
    try {
      return await work();
    } finally {
      gate.depth -= 1;
      if (gate.depth === 0 && talkFetchGate.get(accountId) === gate) {
        talkFetchGate.delete(accountId);
      }
    }
  };

  const next = gate.chain.catch(() => undefined).then(run);
  gate.chain = next;
  return next;
}

function loginInit(accountId: string) {
  const deviceMode = process.env.VYLINE_DEVICE;
  return {
    profile: getVylineProfile(),
    storage: new ProtocolSqliteStorage(accountId, storagePathForAccount(accountId)),
    // VYLINE_DEVICE 未設定時は IOSIPAD（共存 + 安定認証）
    ...(deviceMode !== undefined ? { deviceMode } : {}),
  };
}

function startTalkListeners(client: VylineClient, accountId: string): void {
  const opsListen = process.env.VYLINE_OPS_LISTEN ?? process.env.VYLINE_TALK_LISTEN;
  if (opsListen === "0") {
    log.info({ accountId }, "ops loop disabled (VYLINE_OPS_LISTEN=0)");
    return;
  }
  const delayMs = Number(
    process.env.VYLINE_OPS_LISTEN_DELAY_MS ?? process.env.VYLINE_TALK_LISTEN_DELAY_MS ?? 5_000,
  );
  const previous = opsListenerStartTimers.get(accountId);
  if (previous) clearTimeout(previous);
  const timer = setTimeout(() => {
    opsListenerStartTimers.delete(accountId);
    // Logout can happen during the startup delay. Do not resurrect an ops
    // loop for a client that is no longer the active account session.
    if (clients.get(accountId)?.client !== client) return;
    startFetchOpsLoop(client, accountId);
    log.info({ accountId, delayMs }, "ops loop started");
  }, delayMs);
  opsListenerStartTimers.set(accountId, timer);
}

type FetchedOperation = {
  type?: string | number;
  param1?: string;
  param2?: string;
  param3?: string;
  message?: unknown;
  revision?: number | bigint;
};
/** line 層から呼ぶ service 層の処理。service 層が登録し、line 層は service 層を import しない。 */
export interface SessionServiceHooks {
  processOperations(accountId: string, ops: FetchedOperation[]): Promise<void>;
  warmCache(accountId: string): Promise<void>;
  detachFetchOps(accountId: string): void;
  clearRuntimeCaches(accountId: string): Promise<void>;
}
let sessionHooks: SessionServiceHooks | undefined;

export function registerSessionServiceHooks(hooks: SessionServiceHooks): void {
  sessionHooks = hooks;
}

function startFetchOpsLoop(client: VylineClient, accountId: string): void {
  opsAbortByAccount.get(accountId)?.abort();
  const abort = new AbortController();
  opsAbortByAccount.set(accountId, abort);

  const POLL_INTERVAL_MS = Number(process.env.VYLINE_OPS_POLL_MS ?? 2_000);
  const IDLE_INTERVAL_MS = Number(process.env.VYLINE_OPS_IDLE_MS ?? 8_000);
  const POLL_TIMEOUT_MS = Number(process.env.VYLINE_OPS_TIMEOUT_MS ?? 60_000);

  const getCursor = () =>
    opsRevision.get(accountId) ?? { revision: 0, globalRev: 0, individualRev: 0 };

  async function loop(): Promise<void> {
    let errorStreak = 0;
    if (!opsRevision.has(accountId)) {
      opsRevision.set(accountId, await loadOpsRevisionCursor(accountId));
    }
    while (!abort.signal.aborted && client.base.authToken) {
      try {
        const cursor = getCursor();
        const resp = await client.base.talk.sync({
          limit: 100,
          revision: cursor.revision,
          globalRev: cursor.globalRev,
          individualRev: cursor.individualRev,
          timeout: POLL_TIMEOUT_MS,
        });
        if (abort.signal.aborted) break;

        const opResp = resp?.operationResponse;
        const fullSync = resp?.fullSyncResponse;
        const ops = opResp?.operations ?? [];
        if (abort.signal.aborted || opsAbortByAccount.get(accountId) !== abort) break;
        await processAndCommitOpsRevision(
          accountId,
          cursor,
          { fullSyncResponse: fullSync, operationResponse: opResp },
          async () => {
            if (ops.length === 0) return;
            log.debug({ accountId, count: ops.length }, "ops received");
            if (!sessionHooks) throw new Error("session service hooks are not registered");
            await sessionHooks.processOperations(accountId, ops);
          },
          () => !abort.signal.aborted && opsAbortByAccount.get(accountId) === abort,
        );
        if (abort.signal.aborted || opsAbortByAccount.get(accountId) !== abort) break;

        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, ops.length > 0 ? POLL_INTERVAL_MS : IDLE_INTERVAL_MS);
          abort.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(t);
              resolve();
            },
            { once: true },
          );
        });
        errorStreak = 0;
      } catch (err) {
        if (abort.signal.aborted || clients.get(accountId)?.client !== client) break;
        if (isLineSessionInvalidError(err)) {
          await markSessionReauthRequired(accountId, err);
          break;
        }
        const msg = err instanceof Error ? err.message : String(err);
        const isTimeout =
          err instanceof Error &&
          (err.name === "TimeoutError" || err.message === "The operation timed out.");
        if (isTimeout) {
          // /SYNC4 は長ポール。新着がないままクライアント側の
          // 期限を迎えるのは通常の待機終了なので、警告にしない。
          errorStreak = 0;
          log.debug({ accountId, msg }, "ops long poll timed out, retrying in 5s");
          await new Promise<void>((resolve) => setTimeout(resolve, 5_000));
        } else {
          // 連続エラー時は指数バックオフ（5s → 10s → 20s ... 最大60s）でサーバ負荷を避ける
          errorStreak++;
          const retryMs = Math.min(5_000 * 2 ** (errorStreak - 1), 60_000);
          log.warn({ accountId, msg }, `ops loop error, retrying in ${retryMs / 1000}s`);
          await new Promise<void>((resolve) => setTimeout(resolve, retryMs));
        }
      }
    }
    if (opsAbortByAccount.get(accountId) === abort) opsAbortByAccount.delete(accountId);
    log.info({ accountId }, "ops loop stopped");
  }

  void loop();
}

export function stopFetchOpsLoop(accountId: string): void {
  opsAbortByAccount.get(accountId)?.abort();
  opsAbortByAccount.delete(accountId);
}

function watchAuthToken(client: VylineClient, accountId: string): void {
  const previousCleanup = tokenWatchCleanups.get(accountId);
  if (previousCleanup) previousCleanup();
  tokenWatchCleanups.delete(accountId);

  // このログイン時点の削除世代を記録する。persist が遅れて走ったとき、
  // その後に削除が入っていれば保存をスキップする（下記 persist 参照）。
  const deletionGenerationAtWatch = credentialDeletionGenerationFor(accountId);
  try {
    patchGroupKeyLookup(client);
  } catch (err) {
    log.warn({ accountId, err }, "patchGroupKeyLookup failed");
  }

  startTalkListeners(client, accountId);

  // #541 の E2EE 自己鍵イベント (e2ee:keyMismatch / e2ee:keyUnverified) を
  // Talk Push バッファへ中継する。protocol の BaseClient は型に e2ee:* を
  // 持たないため (#541 も as LooseType で emit)、最小の構造型へキャストする。
  // ログイン時の keychain 取り込みで発火した分はここでは拾えないため、
  // status 側 (getSelfKeyStatusForAccount) が再照合で補う。
  attachE2EEKeyEventListeners(client.base as unknown as E2EEKeyEventEmitter, accountId);

  // スタック内部ログ（RPC request/response 等）は trace で埋める。
  // LOG_LEVEL=trace で詳細確認、通常運用では表示しない。
  // 認証関連など重要なものだけ debug で残す。
  client.base.on("log", ({ type, data }) => {
    const t = type as string;
    if (t === "update:authtoken" || t.startsWith("vyline:e2ee") || t.startsWith("vyline:init")) {
      log.debug(
        { vylineType: t, ...(data as Record<string, unknown> | undefined) },
        "vyline stack event",
      );
      return;
    }
    // RPC request/response など高頻度ログ → trace のみ
    log.trace(
      { vylineType: t, ...(data as Record<string, unknown> | undefined) },
      "vyline stack log",
    );
  });

  const persist = async (reason: string, tokenOverride?: string) => {
    if (clients.get(accountId)?.client !== client) return;
    // ログイン後にセッションが削除された場合、遅れて届いた enrich /
    // リフレッシュの保存が削除済みセッションを復活させないようにする。
    // 復活は removeClient のワイプ判定も狂わせる。
    if (credentialDeletionGenerationFor(accountId) !== deletionGenerationAtWatch) {
      log.debug({ accountId, reason }, "session deleted after login; skipping persist");
      return;
    }
    const token = tokenOverride ?? client.base.authToken ?? client.authToken;
    const profile = client.base.profile;
    const meta: {
      mid?: string;
      displayName?: string;
      picturePath?: string;
      statusMessage?: string;
      deviceMode?: string;
    } = {};
    meta.deviceMode = String(client.base.device);
    if (profile?.mid) meta.mid = String(profile.mid);
    if (profile?.displayName) meta.displayName = String(profile.displayName);
    const pic =
      (profile as { picturePath?: string } | undefined)?.picturePath ??
      (profile as { pictureStatus?: string } | undefined)?.pictureStatus;
    if (pic) meta.picturePath = String(pic);
    if (profile?.statusMessage) meta.statusMessage = String(profile.statusMessage);
    try {
      await saveToken(accountId, token, meta);
      log.debug({ accountId, reason }, "session persisted");
    } catch (err) {
      log.warn({ accountId, reason, err }, "session persist failed");
    }
  };

  void persist("initial");

  // プロフィール取得後に表示名などを追記
  void client.base.talk
    .getProfile()
    .then(async (profile) => {
      if (clients.get(accountId)?.client !== client) return;
      client.base.profile = profile;
      const meta: {
        mid?: string;
        displayName?: string;
        picturePath?: string;
        statusMessage?: string;
      } = {};
      if (profile.mid) meta.mid = String(profile.mid);
      if (profile.displayName) meta.displayName = String(profile.displayName);
      const pic =
        (profile as { picturePath?: string }).picturePath ??
        (profile as { pictureStatus?: string }).pictureStatus;
      if (pic) meta.picturePath = String(pic);
      if (profile.statusMessage) meta.statusMessage = String(profile.statusMessage);
      if (credentialDeletionGenerationFor(accountId) !== deletionGenerationAtWatch) return;
      await updateSessionMeta(accountId, meta);
      await persist("profile");
    })
    .catch((err) => {
      log.debug({ accountId, err }, "profile enrich for session skipped");
    });

  let lastToken = String(client.base.authToken ?? client.authToken ?? "");
  const onTokenUpdate = (nextToken: string) => {
    if (clients.get(accountId)?.client !== client) return;
    if (!nextToken || nextToken === lastToken) return;
    lastToken = nextToken;
    void persist("token-refresh", nextToken);
  };
  client.base.on("update:authtoken", onTokenUpdate);

  let proactiveRefreshInflight = false;
  let refreshRetryAfter = 0;
  let lastRefreshedExpire: number | null = null;
  const maybeProactiveRefresh = async (): Promise<void> => {
    if (proactiveRefreshInflight) return;
    if (Date.now() < refreshRetryAfter) return;
    if (clients.get(accountId)?.client !== client) return;
    proactiveRefreshInflight = true;
    try {
      const refreshToken = await client.base.storage.get("refreshToken");
      if (typeof refreshToken !== "string" || !refreshToken) return;
      const rawExpire = await client.base.storage.get("expire");
      if (typeof rawExpire !== "number" && typeof rawExpire !== "string") return;
      const expireSec = typeof rawExpire === "number" ? rawExpire : Number(rawExpire);
      if (!Number.isFinite(expireSec) || expireSec <= 0) return;
      if (lastRefreshedExpire === expireSec) return;
      const nowSec = Math.floor(Date.now() / 1000);
      const refreshLeadSec = await tokenRefreshLeadSeconds(accountId, String(client.base.device));
      if (nowSec + refreshLeadSec < expireSec) return;
      log.info(
        { accountId, remainingSec: Math.max(0, expireSec - nowSec) },
        "proactively refreshing V3 access token before expiry",
      );
      await client.base.auth.tryRefreshToken();
      refreshRetryAfter = 0;
      const updatedRawExpire = await client.base.storage.get("expire");
      const updatedExpireSec =
        typeof updatedRawExpire === "number" ? updatedRawExpire : Number(updatedRawExpire);
      if (Number.isFinite(updatedExpireSec) && updatedExpireSec > nowSec) {
        lastRefreshedExpire = updatedExpireSec;
      }
      const current = String(client.base.authToken ?? client.authToken ?? "");
      if (current && current !== lastToken) {
        lastToken = current;
        await persist("proactive-token-refresh", current);
      }
    } catch (err) {
      if (clients.get(accountId)?.client !== client) return;
      if (isLineSessionInvalidError(err)) {
        await markSessionReauthRequired(accountId, err);
        return;
      }
      refreshRetryAfter = Date.now() + TOKEN_REFRESH_RETRY_BACKOFF_MS;
      log.warn({ accountId, err }, "proactive V3 token refresh failed; retry scheduled");
    } finally {
      proactiveRefreshInflight = false;
    }
  };

  void maybeProactiveRefresh();

  const interval = setInterval(() => {
    const current = String(client.base.authToken ?? client.authToken ?? "");
    if (current && current !== lastToken) {
      lastToken = current;
      void persist("token-refresh", current);
    }
    void maybeProactiveRefresh();
  }, TOKEN_REFRESH_CHECK_INTERVAL_MS);

  // 再ログインで同じ accountId のウォッチャーが張り直されても古い interval / listener を残さない。
  tokenWatchCleanups.set(accountId, () => {
    clearInterval(interval);
    (
      client.base as unknown as {
        off?: (event: string, listener: (token: string) => void) => void;
      }
    ).off?.("update:authtoken", onTokenUpdate);
  });
}

const tokenWatchCleanups = new Map<string, () => void>();

async function ensureOperationalSession(client: VylineClient, accountId: string): Promise<void> {
  if (client.base.profile?.mid) return;
  const loginProcess = (
    client.base as unknown as { loginProcess?: { ready?: () => Promise<void> } }
  ).loginProcess;
  if (typeof loginProcess?.ready !== "function") return;

  let lastError: unknown;
  for (let attempt = 0; attempt < SESSION_READY_RETRY_DELAYS_MS.length; attempt += 1) {
    if (client.base.profile?.mid) return;
    const delayMs = SESSION_READY_RETRY_DELAYS_MS[attempt]!;
    if (delayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
    try {
      await loginProcess.ready();
      if (client.base.profile?.mid) return;
      lastError = new Error("profile unavailable after login readiness check");
    } catch (error) {
      if (isLineSessionInvalidError(error)) throw error;
      lastError = error;
      log.warn(
        { accountId, attempt: attempt + 1, error },
        "authenticated session not ready yet; retrying",
      );
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`authenticated session not ready: ${accountId}`);
}

export async function loginWithEmail(
  accountId: string,
  email: string,
  password: string,
  onPincode: (pin: string) => void,
  pincode?: string,
): Promise<VylineClient> {
  const profile = getVylineProfile();
  log.info(
    {
      accountId,
      ...deviceLogFields(),
      appVersion: profile.identity.appVersion,
      desktopXLineApplication: profile.identity.xLineApplication,
    },
    "starting email login via Vyline",
  );

  const client = await vylineLoginEmail(
    {
      email,
      password,
      ...(pincode !== undefined ? { pincode } : {}),
      onPincodeRequest(pin: string) {
        log.info({ accountId }, "pincode requested");
        onPincode(pin);
      },
    },
    loginInit(accountId),
  );

  clients.set(accountId, {
    client,
    accountId,
    qrUrl: null,
    qrExpired: false,
    qrError: null,
    pincode: null,
    loggedInAt: Date.now(),
  });
  watchAuthToken(client, accountId);
  void sessionHooks?.warmCache(accountId).catch(() => undefined);
  log.info({ accountId }, "email login success");
  return client;
}

export async function loginWithQRCode(
  accountId: string,
  onQrUrl: (url: string) => void,
): Promise<VylineClient> {
  const profile = getVylineProfile();
  log.info(
    {
      accountId,
      ...deviceLogFields(),
      appVersion: profile.identity.appVersion,
      desktopXLineApplication: profile.identity.xLineApplication,
    },
    "starting QR login via Vyline",
  );

  const managed: ManagedClient = {
    client: null as unknown as VylineClient,
    accountId,
    qrUrl: null,
    qrExpired: false,
    qrError: null,
    pincode: null,
    loggedInAt: null,
  };
  clients.set(accountId, managed);

  const isExpiredError = (err: unknown): boolean => {
    if (!(err instanceof Error)) return false;
    const code = (err as NodeJS.ErrnoException).code ?? "";
    const msg = err.message ?? "";
    return (
      code === "ECONNRESET" ||
      msg.includes("socket connection was closed") ||
      msg.includes("timeout") ||
      msg.includes("expired")
    );
  };

  try {
    const client = await vylineLoginQR(
      {
        onReceiveQRUrl(url: string) {
          log.info({ accountId }, "QR URL received");
          managed.qrUrl = url;
          managed.qrExpired = false;
          managed.qrError = null;
          onQrUrl(url);
        },
        onPincodeRequest(pin: string) {
          log.info({ accountId }, "QR pincode requested");
          managed.pincode = pin;
        },
      },
      loginInit(accountId),
    );

    managed.client = client;
    managed.qrUrl = null;
    managed.qrExpired = false;
    managed.qrError = null;
    managed.pincode = null;
    managed.loggedInAt = Date.now();
    watchAuthToken(client, accountId);
    void sessionHooks?.warmCache(accountId).catch(() => undefined);
    log.info({ accountId }, "QR login success");
    return client;
  } catch (err) {
    if (isExpiredError(err)) {
      log.info({ accountId }, "QR expired — waiting for user to regenerate");
      managed.qrExpired = true;
      managed.qrError = null;
      managed.qrUrl = null;
      managed.pincode = null;
      throw err;
    }
    // 画面に出る文。LINE が利用者向けに返した文だけを使い、内部のエラー文は出さない。
    managed.qrError =
      extractLineAlertMessage(err) ?? "QRログインに失敗しました。もう一度お試しください。";
    managed.qrUrl = null;
    managed.pincode = null;
    throw err;
  }
}

async function loginWithTokenImpl(accountId: string): Promise<VylineClient> {
  const entry = await getToken(accountId);
  if (!entry) throw new Error(`no token for accountId: ${accountId}`);

  const tokenState = await getProtocolTokenState(accountId);
  const nowSec = Math.floor(Date.now() / 1000);
  const refreshLeadSec = await tokenRefreshLeadSeconds(accountId, entry.deviceMode);
  const shouldRefreshBeforeRestore =
    tokenState.hasRefreshToken &&
    typeof tokenState.expire === "number" &&
    tokenState.expire <= nowSec + refreshLeadSec;

  log.info(
    { accountId, refreshBeforeRestore: shouldRefreshBeforeRestore },
    "restoring saved LINE session via Vyline",
  );

  const makeInit = () => ({
    profile: getVylineProfile(),
    storage: new ProtocolSqliteStorage(accountId, entry.storageFile),
    ...(entry.deviceMode ? { deviceMode: entry.deviceMode } : {}),
  });

  let client: VylineClient;
  if (shouldRefreshBeforeRestore) {
    client = await vylineLoginStoredRefreshToken({
      ...makeInit(),
      authToken: entry.authToken,
    });
    await ensureOperationalSession(client, accountId);
  } else {
    let firstClient: VylineClient | undefined;
    try {
      firstClient = await vylineLoginToken(entry.authToken, makeInit());
      await ensureOperationalSession(firstClient, accountId);
      client = firstClient;
    } catch (err) {
      if (!isLineSessionInvalidError(err)) throw err;
      if (firstClient) firstClient.base.disabled = true;
      log.info(
        { accountId, deviceMode: entry.deviceMode },
        "stored authToken rejected; attempting stored refreshToken",
      );
      try {
        const refreshed = await vylineLoginStoredRefreshToken({
          ...makeInit(),
          authToken: entry.authToken,
        });
        await ensureOperationalSession(refreshed, accountId);
        client = refreshed;
      } catch (refreshErr) {
        const msg = refreshErr instanceof Error ? refreshErr.message : String(refreshErr);
        if (msg.includes("refreshToken not found")) {
          throw err;
        }
        throw refreshErr;
      }
    }
  }

  clients.set(accountId, {
    client,
    accountId,
    qrUrl: null,
    qrExpired: false,
    qrError: null,
    pincode: null,
    loggedInAt: Date.now(),
  });
  watchAuthToken(client, accountId);
  void sessionHooks?.warmCache(accountId).catch(() => undefined);
  log.info({ accountId }, "token login success");
  return client;
}

export function loginWithToken(accountId: string): Promise<VylineClient> {
  const existing = clients.get(accountId);
  if (existing?.loggedInAt !== null && existing?.client) {
    return Promise.resolve(existing.client);
  }

  const inflight = tokenRestoreInflight.get(accountId);
  if (inflight) return inflight;

  const restore = loginWithTokenImpl(accountId).finally(() => {
    tokenRestoreInflight.delete(accountId);
  });
  tokenRestoreInflight.set(accountId, restore);
  return restore;
}

export async function loginWithAuthToken(
  accountId: string,
  authToken: string,
  deviceMode?: string,
): Promise<VylineClient> {
  const storagePath = storagePathForAccount(accountId);

  log.info({ accountId }, "login with authToken via Vyline");

  const client = await vylineLoginToken(authToken, {
    profile: getVylineProfile(),
    storage: new ProtocolSqliteStorage(accountId, storagePath),
    ...(deviceMode ? { deviceMode } : {}),
  });

  clients.set(accountId, {
    client,
    accountId,
    qrUrl: null,
    qrExpired: false,
    qrError: null,
    pincode: null,
    loggedInAt: Date.now(),
  });
  watchAuthToken(client, accountId);
  void sessionHooks?.warmCache(accountId).catch(() => undefined);
  log.info({ accountId }, "authToken login success");
  return client;
}

async function restoreAllSessionsImpl(): Promise<void> {
  const tokens = await loadTokens();
  const ids = Object.keys(tokens).filter((id) => !id.endsWith(":content"));
  if (ids.length === 0) {
    log.info("no saved sessions to restore");
    return;
  }
  log.info({ count: ids.length }, "restoring sessions");
  await Promise.allSettled(
    ids.map(async (id) => {
      const mid = tokens[id]?.mid;
      if (mid) {
        await appendDiagnostic(
          mid,
          {
            appVersion: process.env.npm_package_version ?? "dev",
            buildNumber: process.env.VYLINE_BUILD_NUMBER ?? "dev",
            platform: "desktop",
            runtime: `bun ${Bun.version}`,
            os: process.platform,
            connection: { state: "session-restore-start" },
            screen: "startup",
          },
          { event: "backend-startup", accountId: id },
        ).catch(() => undefined);
      }
      try {
        await loginWithToken(id);
        if (mid) {
          await appendDiagnostic(
            mid,
            {
              appVersion: process.env.npm_package_version ?? "dev",
              buildNumber: process.env.VYLINE_BUILD_NUMBER ?? "dev",
              platform: "desktop",
              runtime: `bun ${Bun.version}`,
              os: process.platform,
              connection: { state: "session-restored" },
              screen: "startup",
            },
            { event: "session-restore-success", accountId: id },
          ).catch(() => undefined);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (mid) {
          await appendDiagnostic(
            mid,
            {
              appVersion: process.env.npm_package_version ?? "dev",
              buildNumber: process.env.VYLINE_BUILD_NUMBER ?? "dev",
              platform: "desktop",
              runtime: `bun ${Bun.version}`,
              os: process.platform,
              error: {
                name: err instanceof Error ? err.name : "Error",
                message: msg,
                ...(err instanceof Error && err.stack ? { stack: err.stack } : {}),
              },
              connection: { state: "session-restore-failed" },
              screen: "startup",
            },
            { event: "session-restore-failed", accountId: id },
          ).catch(() => undefined);
        }
        if (isLineSessionInvalidError(err)) {
          await markSessionReauthRequired(id, err);
          return;
        }
        log.warn({ accountId: id, err }, "failed to restore session");
      }
    }),
  );
}

export function restoreAllSessions(): Promise<void> {
  if (!initialSessionRestore) {
    initialSessionRestore = restoreAllSessionsImpl();
  }
  return initialSessionRestore;
}

export function waitForSessionRestore(): Promise<void> {
  return restoreAllSessions();
}

export function getClient(accountId: string): VylineClient | undefined {
  return clients.get(accountId)?.client;
}

export async function getContentClient(accountId: string): Promise<VylineClient> {
  const active = clients.get(accountId)?.client;
  if (!active) throw new Error("not logged in");
  return active;
}

export async function loginContentWithQRCode(
  accountId: string,
  onQrUrl: (url: string) => void,
): Promise<VylineClient> {
  if (!clients.get(accountId)?.client) throw new Error("not logged in");

  const state: {
    url: string | null;
    expired: boolean;
    pincode: string | null;
    inProgress: boolean;
  } = {
    url: null,
    expired: false,
    pincode: null,
    inProgress: true,
  };
  contentQrState.set(accountId, state);
  try {
    const client = await vylineLoginQR(
      {
        onReceiveQRUrl(url: string) {
          state.url = url;
          state.expired = false;
          onQrUrl(url);
        },
        onPincodeRequest(pin: string) {
          state.pincode = pin;
        },
      },
      {
        profile: getVylineProfile(),
        // 副セッションの protocol_kv はメインと別名前空間にする。
        // 同じ accountId を使うと副ログインがメインの refreshToken /
        // expire / e2eeKeys 行を上書きし、メインの自動リフレッシュが
        // 副セッションのトークンで走ってしまう。トークン保存側は
        // 既に contentTokenId を使っているので、ここも合わせる。
        storage: new ProtocolSqliteStorage(
          contentTokenId(accountId),
          `${storagePathForAccount(accountId)}.content-secondary`,
        ),
        deviceMode: "ANDROIDSECONDARY",
      },
    );

    const token = client.authToken ?? client.base.authToken;
    if (!token) throw new Error("content login completed without auth token");
    await saveToken(contentTokenId(accountId), token, {
      storageFile: `${storagePathForAccount(accountId)}.content-secondary`,
    });
    contentClients.set(accountId, Promise.resolve(client));
    state.url = null;
    state.pincode = null;
    state.inProgress = false;
    log.info({ accountId }, "content secondary QR login success");
    return client;
  } catch (error) {
    state.url = null;
    state.pincode = null;
    state.inProgress = false;
    state.expired = true;
    throw error;
  }
}

export function getContentQrState(accountId: string): {
  url: string | null;
  expired: boolean;
  pincode: string | null;
  inProgress: boolean;
  ready: boolean;
} {
  const state = contentQrState.get(accountId);
  return {
    url: state?.url ?? null,
    expired: state?.expired ?? false,
    pincode: state?.pincode ?? null,
    inProgress: state?.inProgress ?? false,
    ready: contentClients.has(accountId),
  };
}

export function listAccounts(): string[] {
  return [...clients.entries()]
    .filter(([, managed]) => managed.loggedInAt !== null && Boolean(managed.client))
    .map(([accountId]) => accountId);
}

export function getQrState(accountId: string): {
  url: string | null;
  expired: boolean;
  pincode: string | null;
  /** QR ログイン処理がメモリ上で進行中か */
  inProgress: boolean;
  error: string | null;
} {
  const m = clients.get(accountId);
  if (!m) return { url: null, expired: false, pincode: null, inProgress: false, error: null };
  const inProgress = m.loggedInAt === null && !m.qrExpired && !m.qrError;
  return {
    url: m.qrUrl,
    expired: m.qrExpired,
    pincode: m.pincode,
    inProgress,
    error: m.qrError,
  };
}

export function getAuthToken(accountId: string): string | null {
  const m = clients.get(accountId);
  if (!m?.client) return null;
  return m.client.authToken ?? m.client.base.authToken ?? null;
}

export function getQrUrl(accountId: string): string | null {
  return clients.get(accountId)?.qrUrl ?? null;
}

export function getLoggedInAt(accountId: string): number | null {
  return clients.get(accountId)?.loggedInAt ?? null;
}

export async function markSessionReauthRequired(accountId: string, err?: unknown): Promise<void> {
  await removeClient(accountId);
  try {
    await updateSessionMeta(accountId, { reauthRequired: true });
  } catch (metaErr) {
    log.warn({ accountId, err: metaErr }, "failed to mark session reauthRequired");
  }
  const details = err ? extractLineErrorDetails(err) : null;
  log.warn(
    {
      accountId,
      code: details?.code || undefined,
      reason: details?.reason || undefined,
    },
    "LINE session invalidated; reauthentication required",
  );
}

export async function removeClient(accountId: string): Promise<void> {
  const listenerStartTimer = opsListenerStartTimers.get(accountId);
  if (listenerStartTimer) {
    clearTimeout(listenerStartTimer);
    opsListenerStartTimers.delete(accountId);
  }
  stopFetchOpsLoop(accountId);
  sessionHooks?.detachFetchOps(accountId);
  resetIncomingCalls(accountId);
  clearE2EEKeyEvents(accountId);
  await endManagedCallsForAccount(accountId).catch((err) => {
    log.warn({ accountId, err }, "account calls could not be ended during client removal");
  });
  const cleanupTokenWatch = tokenWatchCleanups.get(accountId);
  if (cleanupTokenWatch) {
    cleanupTokenWatch();
    tokenWatchCleanups.delete(accountId);
  }
  clients.delete(accountId);
  contentClients.delete(accountId);
  contentQrState.delete(accountId);
  resetAgentISession(accountId);
  await sessionHooks?.clearRuntimeCaches(accountId).catch((err) => {
    log.warn({ accountId, err }, "account runtime caches could not be released");
  });
  await releaseAccountChatCache(accountId).catch((err) => {
    log.warn({ accountId, err }, "chat cache release failed after client removal");
  });
  await releaseAccountMessageLog(accountId).catch((err) => {
    log.warn({ accountId, err }, "message log release failed after client removal");
  });
  await releaseAccountChatLocks(accountId).catch((err) => {
    log.warn({ accountId, err }, "chat lock release failed after client removal");
  });
  closeSquareStore(accountId);
  releaseMediaStorageCache(accountId);
  // 保存セッションが残っている通常ログアウトでは protocol_kv を残し、
  // 次回復元に使えるようにする。保存済みセッションが無い場合だけ
  // （セッション/アカウント削除済み、または復元時 auth 失敗）資格情報の
  // 残骸を消す。ログイン直後の初回保存は fire-and-forget のため、判定前に
  // 実行中の資格情報書き込みが終わるのを待つ。保存セッションの確認に
  // 失敗した場合は残す側に倒す。
  await waitForCredentialMutations(accountId);
  const keepProtocolData = await hasSavedSession(accountId).catch(() => true);
  if (!keepProtocolData) {
    await deleteAccountProtocolData(accountId).catch((err) => {
      log.warn({ accountId, err }, "account protocol data could not be deleted");
    });
  }
  log.info({ accountId }, "client removed");
}
