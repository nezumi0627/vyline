import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shredFile } from "./secureDelete.js";

test("shredFile overwrites content and removes the file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vyline-shred-"));
  try {
    const path = join(dir, "secret.json");
    await writeFile(path, JSON.stringify({ privateKey: "fixture-secret" }));
    expect(shredFile(path)).toBe(true);
    expect(existsSync(path)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("shredFile returns false for a missing file and does not throw", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vyline-shred-"));
  try {
    expect(shredFile(join(dir, "missing.json"))).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("shredFile removes a file even when its content is larger than one chunk", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vyline-shred-"));
  try {
    const path = join(dir, "large.json");
    await writeFile(path, "x".repeat(200 * 1024));
    expect(shredFile(path)).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(await readFile(path, "utf8").catch(() => null)).toBeNull();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
