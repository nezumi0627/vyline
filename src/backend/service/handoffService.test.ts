import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { closeSqlite } from "../storage/sqlite.js";

const previousDataDir = process.env.VYLINE_DATA_DIR;

// テストごとに VYLINE_DATA_DIR を変える。
beforeEach(closeSqlite);
afterAll(() => {
  if (previousDataDir === undefined) {
    // assigning undefined recreates the data-dir bug as a literal path.
    delete process.env.VYLINE_DATA_DIR;
  } else process.env.VYLINE_DATA_DIR = previousDataDir;
});

describe("handoff archive", () => {
  test("exports a verifiable zip and rejects tampering", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "vyline-handoff-"));
    process.env.VYLINE_DATA_DIR = dataDir;
    const { exportHandoff, importHandoff } = await import("./handoffService.js");
    const mid = "u1234567890abcdef1234567890abcdef";
    const exported = await exportHandoff(mid, "web");
    expect(exported.filename).toMatch(/^[0-9a-f-]+\.zip$/);
    expect(exported.manifest.account.midHash).toHaveLength(16);
    await expect(importHandoff(mid, exported.archiveBase64, "overwrite")).resolves.toMatchObject({
      imported: ["settings.json", "preferences.json"],
    });
    const tampered = Buffer.from(exported.archiveBase64, "base64");
    // flip a byte inside the file data region to trigger hash mismatch (last byte is EOCD)
    const pos = Math.floor(tampered.length / 3);
    tampered[pos] = (tampered[pos] ?? 0) ^ 1;
    await expect(importHandoff(mid, tampered.toString("base64"), "overwrite")).rejects.toThrow();
    closeSqlite();
    await rm(dataDir, { recursive: true, force: true });
  });

  test("inspects an archive before importing and detects the account mismatch", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "vyline-handoff-inspect-"));
    process.env.VYLINE_DATA_DIR = dataDir;
    const { exportHandoff, inspectHandoff } = await import("./handoffService.js");
    const mid = "u1234567890abcdef1234567890abcdef";
    const exported = await exportHandoff(mid, "desktop");
    expect(await inspectHandoff(mid, exported.archiveBase64)).toMatchObject({
      matchesCurrentAccount: true,
      files: ["settings.json", "preferences.json"],
    });
    expect(
      await inspectHandoff("uabcdef1234567890abcdef1234567890", exported.archiveBase64),
    ).toMatchObject({
      matchesCurrentAccount: false,
    });
    closeSqlite();
    await rm(dataDir, { recursive: true, force: true });
  });

  test("rejects importing an archive for another account", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "vyline-handoff-account-"));
    process.env.VYLINE_DATA_DIR = dataDir;
    const { exportHandoff, importHandoff } = await import("./handoffService.js");
    const exported = await exportHandoff("u1234567890abcdef1234567890abcdef", "desktop");

    await expect(
      importHandoff("uabcdef1234567890abcdef1234567890", exported.archiveBase64, "overwrite"),
    ).rejects.toThrow("handoff account mismatch");
    closeSqlite();
    await rm(dataDir, { recursive: true, force: true });
  });

  test("rejects a small compressed archive that expands beyond the handoff limit", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "vyline-handoff-zip-bomb-"));
    process.env.VYLINE_DATA_DIR = dataDir;
    const { inspectHandoff } = await import("./handoffService.js");
    const archive = await new Bun.Archive(
      { "settings.json": "A".repeat(21 * 1024 * 1024) },
      { format: "zip" },
    ).bytes();

    expect(archive.byteLength).toBeLessThan(5 * 1024 * 1024);
    await expect(
      inspectHandoff("u1234567890abcdef1234567890abcdef", Buffer.from(archive).toString("base64")),
    ).rejects.toThrow("handoff archive expands beyond safe limits");
    closeSqlite();
    await rm(dataDir, { recursive: true, force: true });
  });

  test("rejects unsafe archive entry paths before extraction", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "vyline-handoff-path-"));
    process.env.VYLINE_DATA_DIR = dataDir;
    const { inspectHandoff } = await import("./handoffService.js");
    const archive = await new Bun.Archive({ "__/settings.json": "" }, { format: "zip" }).bytes();
    // Bun.Archive は `../` を取り除いて書くので、同じ長さの名前で作ってから書き換える。
    const unsafe = Buffer.from(archive).toString("latin1").replaceAll("__/", "../");

    await expect(inspectHandoff("u1234567890abcdef1234567890abcdef", btoa(unsafe))).rejects.toThrow(
      "unsafe handoff path",
    );
    closeSqlite();
    await rm(dataDir, { recursive: true, force: true });
  });
});
