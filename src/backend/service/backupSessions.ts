/**
 * バックアップ復元セッションの共通管理。
 * Android / iOS 両サービスで同一の TTL・上限・破棄セマンティクスを使う。
 * 未完了セッションは温存し、完了済みだけを古い順に消す（pruneTimedCache とは
 * 意味が違うため置き換え不可）。
 */
export const BACKUP_SESSION_TTL_MS = 6 * 60 * 60 * 1_000;
export const MAX_BACKUP_SESSIONS = 128;

export interface BackupSessionLike {
  id: string;
  completedAt: number | null;
}

export function pruneSessions<T extends BackupSessionLike>(
  sessions: Map<string, T>,
  now = Date.now(),
): void {
  for (const [id, session] of sessions) {
    if (session.completedAt !== null && now - session.completedAt >= BACKUP_SESSION_TTL_MS) {
      sessions.delete(id);
    }
  }
  if (sessions.size <= MAX_BACKUP_SESSIONS) return;
  const finished = [...sessions.values()]
    .filter((session) => session.completedAt !== null)
    .sort((left, right) => (left.completedAt ?? 0) - (right.completedAt ?? 0));
  for (const session of finished) {
    if (sessions.size <= MAX_BACKUP_SESSIONS) break;
    sessions.delete(session.id);
  }
}
