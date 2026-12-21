import { expect, test } from "bun:test";
import { join } from "node:path";
import { getDataDir } from "../storage/dataDir.js";
import { isDesktopKeysDumpRemovable } from "./restoreDesktop.js";

test("removes data-dir key dumps after import, never source evidence", () => {
  expect(isDesktopKeysDumpRemovable(join(getDataDir(), "desktop-e2ee-keys.json"))).toBe(true);
  expect(isDesktopKeysDumpRemovable(join(process.cwd(), "data", "desktop-e2ee-keys.json"))).toBe(
    true,
  );
  expect(
    isDesktopKeysDumpRemovable(
      join(process.cwd(), "Vyline", "backend", "data", "desktop-e2ee-keys.json"),
    ),
  ).toBe(true);
  expect(
    isDesktopKeysDumpRemovable(
      join(process.cwd(), "source", "desktop", "e2ee", "desktop-e2ee-keys.json"),
    ),
  ).toBe(false);
  expect(isDesktopKeysDumpRemovable("/tmp/somewhere/desktop-e2ee-keys.json")).toBe(false);
});
