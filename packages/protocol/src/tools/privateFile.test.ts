import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import {
  PRIVATE_FILE_MODE,
  removeFileBestEffort,
  tightenExistingFile,
  writePrivateFile,
} from "./privateFile.js";

const dir = join(tmpdir(), `vyline-private-file-${process.pid}`);
mkdirSync(dir, { recursive: true });

const created: string[] = [];
afterEach(() => {
  for (const path of created.splice(0)) removeFileBestEffort(path);
});

function modeOf(path: string): number {
  return statSync(path).mode & 0o777;
}

describe("writePrivateFile", () => {
  test("creates the file with 0600", () => {
    const path = join(dir, "new-dump.json");
    created.push(path);
    writePrivateFile(path, JSON.stringify({ keys: [] }));
    expect(modeOf(path)).toBe(PRIVATE_FILE_MODE);
  });

  test("tightens a pre-existing 0644 file to 0600", () => {
    const path = join(dir, "existing-dump.json");
    created.push(path);
    writeFileSync(path, "{}", { encoding: "utf8", mode: 0o644 });
    chmodSync(path, 0o644);
    expect(modeOf(path)).toBe(0o644);
    writePrivateFile(path, JSON.stringify({ keys: [] }));
    expect(modeOf(path)).toBe(PRIVATE_FILE_MODE);
  });
});

describe("tightenExistingFile", () => {
  test("tightens a pre-existing 0644 file to 0600 and ignores a missing file", () => {
    const path = join(dir, "raw.txt");
    created.push(path);
    writeFileSync(path, "raw scan", { encoding: "utf8", mode: 0o644 });
    chmodSync(path, 0o644);
    expect(modeOf(path)).toBe(0o644);
    tightenExistingFile(path);
    expect(modeOf(path)).toBe(PRIVATE_FILE_MODE);
    expect(() => tightenExistingFile(join(dir, "does-not-exist.txt"))).not.toThrow();
  });
});

describe("removeFileBestEffort", () => {
  test("removes the file and ignores a missing file", () => {
    const path = join(dir, "to-remove.txt");
    writeFileSync(path, "x", "utf8");
    expect(existsSync(path)).toBe(true);
    removeFileBestEffort(path);
    expect(existsSync(path)).toBe(false);
    expect(() => removeFileBestEffort(path)).not.toThrow();
  });
});
