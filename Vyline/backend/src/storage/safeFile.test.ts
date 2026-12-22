import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { safePathComponent } from "./safeFile.js";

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
