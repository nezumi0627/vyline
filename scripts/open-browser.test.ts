import { afterEach, expect, spyOn, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBrowser } from "./open-browser.ts";

const path = process.env.PATH;
afterEach(() => {
  process.env.PATH = path;
});

test.skipIf(process.platform === "win32").each([
  ["xdg-open が無い", null, 1],
  ["xdg-open が失敗する", 3, 1],
  ["xdg-open が成功する", 0, 0],
])("%s ときの URL の表示", async (_, exitCode, lines) => {
  const dir = await mkdtemp(join(tmpdir(), "vyline-open-"));
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    if (exitCode !== null) {
      await writeFile(join(dir, "xdg-open"), `#!/bin/sh\nexit ${exitCode}\n`);
      await chmod(join(dir, "xdg-open"), 0o755);
    }
    process.env.PATH = dir;
    await openBrowser("http://127.0.0.1:18765");
    expect(log).toHaveBeenCalledTimes(lines);
    if (lines) expect(log.mock.calls[0]![0]).toContain("http://127.0.0.1:18765");
  } finally {
    log.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});
