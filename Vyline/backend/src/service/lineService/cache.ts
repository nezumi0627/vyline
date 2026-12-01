/**
 * lineService/cache.ts — 揮発キャッシュの共通基盤（leaf モジュール）。
 *
 * これまで lineService 各モジュールに散在していた手作り Map/Set キャッシュ
 * （個別 TTL・個別 invalidation・手動列挙の logout clear）を 1 つのユーティリティに集約する。
 * 全インスタンスは生成時に registry へ登録され、アカウント切替/ログアウト時は
 * clearRegisteredAccountCaches() 1 本で解放できる（列挙漏れによるキャッシュ残留を防ぐ）。
 *
 * ドメインを持たない最小の leaf モジュール。他の lineService モジュールを import しない。
 */

/** アカウント単位で解放できるキャッシュの最小インターフェース */
export interface AccountClearableCache {
  clearAccount(accountId: string): void;
}

const registry = new Set<AccountClearableCache>();

/** 登録済みの全揮発キャッシュをアカウント単位で解放する。 */
export function clearRegisteredAccountCaches(accountId: string): void {
  for (const cache of registry) cache.clearAccount(accountId);
}

/** テスト用: registry 登録数を返す */
export function registeredAccountCacheCount(): number {
  return registry.size;
}

/**
 * キーが `accountId` そのもの（アカウント単位キャッシュ）か
 * `${accountId}:` プレフィックス（チャット/MID 単位キャッシュ）かに関わらず解放する。
 */
function sweepAccountKeys(
  store: { keys(): IterableIterator<string>; delete(key: string): unknown },
  accountId: string,
): void {
  const prefix = `${accountId}:`;
  for (const key of store.keys()) {
    if (key === accountId || key.startsWith(prefix)) store.delete(key);
  }
}

type TimedEntry<V> = { at: number; ttlMs: number | null; value: V };

/**
 * TTL + 上限つきの Map キャッシュ。
 * - `get` / `has` は TTL 内のエントリだけを返す（期限切れは absent 扱い）
 * - `peek` / `entry` は TTL を無視する（stale フォールバック用）
 * - `set` は LRU 的に最新へ並べ替え、maxSize を超えた分は最古から捨てる
 * - エントリごとの TTL 上書き（`set(..., { ttlMs })`）も可（media flow / messageBoxes 用）
 */
export class TtlCache<V> implements AccountClearableCache {
  private readonly map = new Map<string, TimedEntry<V>>();

  constructor(private readonly opts: { ttlMs: number | null; maxSize: number }) {
    registry.add(this);
  }

  private isFresh(entry: TimedEntry<V>, now: number): boolean {
    return entry.ttlMs == null || now - entry.at < entry.ttlMs;
  }

  /** TTL 内の値だけ返す。期限切れ・未登録は undefined */
  get(key: string, now = Date.now()): V | undefined {
    const entry = this.map.get(key);
    if (!entry || !this.isFresh(entry, now)) return undefined;
    return entry.value;
  }

  /** TTL を無視して値を返す（stale フォールバック用） */
  peek(key: string): V | undefined {
    return this.map.get(key)?.value;
  }

  /** 生エントリ（TTL チェックなし）。`at` を引き継ぐ更新用 */
  entry(key: string): { at: number; value: V } | undefined {
    return this.map.get(key);
  }

  /** TTL 内の生エントリ。null/undefined を値に持つキャッシュの hit 判定用 */
  freshEntry(key: string, now = Date.now()): { at: number; value: V } | undefined {
    const entry = this.map.get(key);
    if (!entry || !this.isFresh(entry, now)) return undefined;
    return entry;
  }

  /** TTL 内に記録があるか（miss/backoff/throttle ウィンドウ判定用） */
  has(key: string, now = Date.now()): boolean {
    return this.freshEntry(key, now) !== undefined;
  }

  /** 記録時刻。TTL 切れでも返す（throttle 間隔の判定用） */
  lastAt(key: string): number | undefined {
    return this.map.get(key)?.at;
  }

  set(key: string, value: V, opts?: { at?: number; ttlMs?: number | null }): void {
    this.map.delete(key);
    this.map.set(key, {
      at: opts?.at ?? Date.now(),
      ttlMs: opts?.ttlMs === undefined ? this.opts.ttlMs : opts.ttlMs,
      value,
    });
    while (this.map.size > this.opts.maxSize) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.map.delete(oldest.value);
    }
  }

  delete(key: string): boolean {
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  keys(): IterableIterator<string> {
    return this.map.keys();
  }

  get size(): number {
    return this.map.size;
  }

  clearAccount(accountId: string): void {
    sweepAccountKeys(this.map, accountId);
  }
}

/**
 * セッション寿命のマーカー Set（warm 済み・解決失敗・平文 fallback 等）。
 * 従来の素の Set と同じ add/has/delete に、アカウント単位の解放だけを足したもの。
 */
export class KeyedSet implements AccountClearableCache {
  private readonly set = new Set<string>();

  constructor() {
    registry.add(this);
  }

  add(key: string): void {
    this.set.add(key);
  }

  has(key: string): boolean {
    return this.set.has(key);
  }

  delete(key: string): boolean {
    return this.set.delete(key);
  }

  clear(): void {
    this.set.clear();
  }

  get size(): number {
    return this.set.size;
  }

  clearAccount(accountId: string): void {
    sweepAccountKeys(this.set, accountId);
  }
}

/**
 * 同一キーの並行 Promise を 1 本にまとめる inflight dedup キャッシュ。
 * 完了・失敗のどちらでも自動解放される。
 */
export class InflightCache<T> implements AccountClearableCache {
  private readonly map = new Map<string, Promise<T>>();

  constructor() {
    registry.add(this);
  }

  /** 実行中なら既存 Promise を返し、なければ factory を実行して共有する */
  get(key: string): Promise<T> | undefined {
    return this.map.get(key);
  }

  dedup(key: string, factory: () => Promise<T>): Promise<T> {
    const existing = this.map.get(key);
    if (existing) return existing;
    const task = factory();
    this.map.set(key, task);
    const cleanup = () => {
      this.map.delete(key);
    };
    task.then(cleanup, cleanup);
    return task;
  }

  delete(key: string): boolean {
    return this.map.delete(key);
  }

  get size(): number {
    return this.map.size;
  }

  clearAccount(accountId: string): void {
    sweepAccountKeys(this.map, accountId);
  }
}
