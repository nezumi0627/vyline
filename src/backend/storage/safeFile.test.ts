import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { safePathComponent, writeBinaryAtomic, writeTextAtomic } from "./safeFile.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("safePathComponent (S-03)", () => {
  test("never returns a dot-only component", () => {
    expect(safePathComponent(".")).toBe("_");
    expect(safePathComponent("..")).toBe("_");
    expect(safePathComponent("...")).toBe("_");
  });

  test("neutralizes leading dots", () => {
    expect(safePathComponent(".hidden")).toBe("_hidden");
    expect(safePathComponent("..hidden")).toBe("_hidden");
  });

  test("keeps ordinary components and inner dots intact", () => {
    expect(safePathComponent("u1234567890abcdef")).toBe("u1234567890abcdef");
    expect(safePathComponent("settings.json")).toBe("settings.json");
    expect(safePathComponent("my-account_1")).toBe("my-account_1");
  });

  test("still replaces separators and falls back on empty input", () => {
    expect(safePathComponent("a/b\\c")).toBe("a_b_c");
    expect(safePathComponent("")).toBe("unknown");
    expect(safePathComponent("", "fallback")).toBe("fallback");
  });

  test("a traversal mid cannot escape the accounts directory", () => {
    const dataDir = "/data";
    const target = join(dataDir, "accounts", safePathComponent(".."), "settings.json");
    expect(target).toBe(join(dataDir, "accounts", "_", "settings.json"));
    expect(target.startsWith(`${join(dataDir, "accounts")}/`)).toBe(true);
  });
});

describe("atomic file writes", () => {
  test("binary writes default to owner-only permissions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vyline-safefile-"));
    tempDirs.push(dir);
    const target = join(dir, "media.bin");
    await writeBinaryAtomic(target, new Uint8Array([1, 2, 3]));
    const info = await stat(target);
    expect(info.mode & 0o777).toBe(0o600);
  });

  test("binary writes accept an explicit mode (subject to the process umask)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vyline-safefile-"));
    tempDirs.push(dir);
    const target = join(dir, "media.bin");
    await writeBinaryAtomic(target, new Uint8Array([1, 2, 3]), 0o644);
    const info = await stat(target);
    expect(info.mode & 0o777).toBe(0o644 & ~process.umask());
  });

  test("text writes keep their owner-only default", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vyline-safefile-"));
    tempDirs.push(dir);
    const target = join(dir, "data.txt");
    await writeTextAtomic(target, "hello");
    const info = await stat(target);
    expect(info.mode & 0o777).toBe(0o600);
  });
});
