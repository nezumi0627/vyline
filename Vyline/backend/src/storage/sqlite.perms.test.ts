import { expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("SQLite database and WAL sidecars are created with mode 0600", async () => {
  if (process.platform === "win32") return;
  const dataDir = await mkdtemp(join(tmpdir(), "vyline-sqlite-perms-"));
  const previousDataDir = process.env.VYLINE_DATA_DIR;
  process.env.VYLINE_DATA_DIR = dataDir;
  try {
    const { closeSqlite, sqlite } = await import("./sqlite.js");
    try {
      // スキーマ作成で -wal が作られる（WAL モード既定）。
      sqlite.exec("CREATE TABLE IF NOT EXISTS perms_probe (id INTEGER PRIMARY KEY)");
      sqlite.query("INSERT INTO perms_probe (id) VALUES (?)").run(1);
      const dbPath = join(dataDir, "vyline.sqlite");
      expect((await stat(dbPath)).mode & 0o777).toBe(0o600);
      for (const suffix of ["-wal", "-shm"]) {
        expect((await stat(`${dbPath}${suffix}`)).mode & 0o777).toBe(0o600);
      }
    } finally {
      closeSqlite();
    }
  } finally {
    if (previousDataDir === undefined) {
      // biome-ignore lint/performance/noDelete: assigning undefined recreates the data-dir bug as a literal path.
      delete process.env.VYLINE_DATA_DIR;
    } else process.env.VYLINE_DATA_DIR = previousDataDir;
    await rm(dataDir, { recursive: true, force: true });
  }
});
