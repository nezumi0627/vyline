/**
 * lib/eventsStream.ts
 *
 * backend SSE (GET /api/line/:accountId/events/stream) の接続管理。
 * 通知は seq のみなので、受信時は従来の pollIncoming を即時呼ぶ
 * （push-triggered pull）— イベント本文の適用経路は poll と 1 つに保つ。
 *
 * EventSource は通信断なら自動再接続するが、HTTP エラー応答では CLOSED のまま
 * 再試行しない。CLOSED を検出したら backoff で明示的に張り直す。
 * heartbeat が止まる半開き状態は watchdog で検出して張り直す。
 */

import { ensureSubdeviceAuthCookies } from "../api/client.js";

/** server heartbeat (20s) の 3 倍。これを超えて無言なら半開きとみなす。 */
export const EVENTS_STREAM_HEARTBEAT_TIMEOUT_MS = 60_000;
const RECONNECT_MIN_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 30_000;
const EVENTSOURCE_CLOSED = 2;

/**
 * events 定期 poll の間隔。push が生きている間は保険用途の大間隔に落とす
 * （新着は SSE で即時に届くため）。push が落ちている間は従来の間隔に戻す。
 */
export function eventsPollIntervalMs(
  visibility: "visible" | "hidden",
  focused: boolean,
  pushLive: boolean,
): number {
  if (visibility === "hidden") return 60_000;
  if (pushLive) return 300_000;
  return focused ? 2_000 : 8_000;
}

export function eventsStreamUrl(accountId: string): string {
  // 認証は cookie 経由（query param はアクセスログに残るため使わない）
  return `/api/line/${encodeURIComponent(accountId)}/events/stream`;
}

type EventSourceLike = {
  readyState: number;
  close(): void;
  addEventListener(type: string, listener: (ev: { data?: unknown }) => void): void;
};

export interface EventsStreamDeps {
  accountId: string;
  /** drain 済みカーソル（store runtime の eventPollCursor） */
  getCursor: () => number;
  /** pollIncoming 相当。Promise を返してもよい（通知は直列化される） */
  triggerSync: () => unknown;
  /** テスト用差し替え。未指定ならグローバルの EventSource */
  eventSourceImpl?: new (
    url: string,
  ) => EventSourceLike;
  now?: () => number;
  /** push の生き死にが変わった時に呼ぶ（poll 間隔の即時切替用） */
  onLivenessChange?: (live: boolean) => void;
  /** テスト用の待ち時間調整 */
  reconnectBaseDelayMs?: number;
  heartbeatTimeoutMs?: number;
}

export interface EventsStreamController {
  close(): void;
  isLive(): boolean;
}

export function createEventsStream(deps: EventsStreamDeps): EventsStreamController {
  const Impl =
    deps.eventSourceImpl ??
    (typeof EventSource !== "undefined"
      ? (EventSource as unknown as new (
          url: string,
        ) => EventSourceLike)
      : undefined);
  const now = deps.now ?? (() => Date.now());
  const reconnectBaseDelayMs = deps.reconnectBaseDelayMs ?? RECONNECT_MIN_DELAY_MS;
  const heartbeatTimeoutMs = deps.heartbeatTimeoutMs ?? EVENTS_STREAM_HEARTBEAT_TIMEOUT_MS;
  let es: EventSourceLike | null = null;
  let closed = false;
  let live = false;
  let lastFrameAt = 0;
  let reconnectAttempts = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let syncRunning = false;
  let syncAgain = false;

  // inflight 中に届いた通知は 1 回だけ追加分を実行する。これで
  // 「drain 読み取り後・応答到着前に push されたイベント」が置き去りにならない。
  const requestSync = () => {
    if (closed) return;
    if (syncRunning) {
      syncAgain = true;
      return;
    }
    syncRunning = true;
    void (async () => {
      do {
        syncAgain = false;
        try {
          await deps.triggerSync();
        } catch {
          /* triggerSync (pollIncoming) は内部でエラーを握りつぶす設計。保険。 */
        }
      } while (syncAgain);
      syncRunning = false;
    })();
  };

  const handleSeqFrame = (raw: unknown) => {
    lastFrameAt = now();
    let seq: number | undefined;
    try {
      const parsed = JSON.parse(String(raw)) as { seq?: unknown };
      if (typeof parsed.seq === "number") seq = parsed.seq;
    } catch {
      /* 壊れた frame は liveness のみ更新 */
    }
    // seq がカーソルと一致 = 既に drain 済み。不一致なら新着（または buffer reset 兆候）。
    if (seq === undefined || seq !== deps.getCursor()) requestSync();
  };

  const setLive = (next: boolean) => {
    if (live === next) return;
    live = next;
    deps.onLivenessChange?.(next);
  };

  const connect = () => {
    if (closed || !Impl) return;
    es?.close();
    // EventSource はカスタムヘッダを送れないため、認証情報を専用 cookie に写してから開く
    ensureSubdeviceAuthCookies();
    const source = new Impl(eventsStreamUrl(deps.accountId));
    es = source;
    source.addEventListener("open", () => {
      reconnectAttempts = 0;
      lastFrameAt = now();
      setLive(true);
      requestSync(); // 接続・再接続時に一度追いつく
    });
    for (const type of ["hello", "events", "heartbeat"]) {
      source.addEventListener(type, (ev) => handleSeqFrame(ev.data));
    }
    source.addEventListener("error", () => {
      setLive(false);
      if (source.readyState === EVENTSOURCE_CLOSED) {
        // HTTP エラー応答では自動再接続されないので backoff で張り直す
        if (!reconnectTimer && !closed) {
          const delay = Math.min(
            RECONNECT_MAX_DELAY_MS,
            reconnectBaseDelayMs * 2 ** reconnectAttempts,
          );
          reconnectAttempts += 1;
          reconnectTimer = setTimeout(() => {
            reconnectTimer = undefined;
            connect();
          }, delay);
        }
      } else {
        // CONNECTING = browser の自動再接続中。watchdog の誤検出を避けるため時刻を進める。
        lastFrameAt = now();
      }
    });
  };

  const watchdog = setInterval(
    () => {
      if (closed || !live || lastFrameAt <= 0) return;
      if (now() - lastFrameAt > heartbeatTimeoutMs) {
        // heartbeat が止まった半開き接続は張り直す
        setLive(false);
        connect();
      }
    },
    Math.max(1, heartbeatTimeoutMs / 2),
  );

  connect();

  return {
    close: () => {
      closed = true;
      setLive(false);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(watchdog);
      es?.close();
      es = null;
    },
    isLive: () => live,
  };
}
