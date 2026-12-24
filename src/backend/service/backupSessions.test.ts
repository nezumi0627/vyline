import { expect, test } from "bun:test";
import {
  BACKUP_SESSION_TTL_MS,
  MAX_BACKUP_SESSIONS,
  pruneSessions,
  type BackupSessionLike,
} from "./backupSessions.js";

function makeSession(id: string, completedAt: number | null): BackupSessionLike {
  return { id, completedAt };
}

test("removes completed sessions older than the TTL and keeps unfinished ones", () => {
  const now = 1_000_000;
  const sessions = new Map<string, BackupSessionLike>([
    ["old-finished", makeSession("old-finished", now - BACKUP_SESSION_TTL_MS)],
    ["recent-finished", makeSession("recent-finished", now - BACKUP_SESSION_TTL_MS + 1)],
    ["unfinished-old", makeSession("unfinished-old", null)],
  ]);

  pruneSessions(sessions, now);

  expect([...sessions.keys()].sort()).toEqual(["recent-finished", "unfinished-old"]);
});

test("evicts only finished sessions, oldest first, when over the limit", () => {
  const now = 1_000_000;
  const sessions = new Map<string, BackupSessionLike>();
  // Unfinished sessions must survive even when the map is over the limit.
  for (let i = 0; i < MAX_BACKUP_SESSIONS - 1; i++) {
    sessions.set(`unfinished-${i}`, makeSession(`unfinished-${i}`, null));
  }
  sessions.set("finished-oldest", makeSession("finished-oldest", now - 3000));
  sessions.set("finished-newer", makeSession("finished-newer", now - 1000));

  pruneSessions(sessions, now);

  expect(sessions.size).toBe(MAX_BACKUP_SESSIONS);
  expect(sessions.has("finished-oldest")).toBe(false);
  expect(sessions.has("finished-newer")).toBe(true);
  expect(sessions.has("unfinished-0")).toBe(true);
});

test("does nothing when the session count is within the limit", () => {
  const sessions = new Map<string, BackupSessionLike>([
    ["a", makeSession("a", 100)],
    ["b", makeSession("b", null)],
  ]);

  pruneSessions(sessions, 200);

  expect([...sessions.keys()]).toEqual(["a", "b"]);
});
