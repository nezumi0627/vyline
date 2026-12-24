import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";

const ID = "sample";
const MANIFEST = { id: ID, name: "Sample", version: "1.0.0", main: "index.js", permissions: [] };
const FILES = {
  "index.js": 'import "./lib/helper.js"; export default { activate() {} };',
  "lib/helper.js": "export const value = 1;",
};
const ZIP = zipSync({
  "manifest.json": strToU8(JSON.stringify(MANIFEST)),
  "index.js": strToU8(FILES["index.js"]),
  "lib/": new Uint8Array(),
  "lib/helper.js": strToU8(FILES["lib/helper.js"]),
});
const SHA256 = createHash("sha256").update(ZIP).digest("hex");

let root: string;
let filesDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vyline-plugin-integrity-"));
  filesDir = join(root, "data/plugins", ID, "versions", SHA256.slice(0, 12), "files");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** 台帳をディスクから読み直す、起動し直した状態を作る。保存先は読み込み時の作業フォルダーで決まる。 */
async function boot(): Promise<typeof import("./pluginPlatform.js")> {
  const cwd = process.cwd();
  process.chdir(root);
  try {
    return await import(`./pluginPlatform.ts?integrity=${crypto.randomUUID()}`);
  } finally {
    process.chdir(cwd);
  }
}

test("an unmodified plugin is activated after a restart", async () => {
  await (await boot()).installPluginFromZip(ZIP);
  const platform = await boot();
  await platform.initPlugins();
  expect(platform.isPluginActive(ID)).toBe(true);
});

test.each(["index.js", "lib/helper.js", "manifest.json"])(
  "a plugin whose extracted %s was changed or removed is not activated until reinstalled",
  async (name) => {
    await (await boot()).installPluginFromZip(ZIP);
    const platform = await boot();

    await writeFile(join(filesDir, name), "export default { activate() {} };");
    await expect(platform.activatePlugin(ID)).rejects.toThrow("integrity check failed");
    await rm(join(filesDir, name));
    await expect(platform.activatePlugin(ID)).rejects.toThrow("integrity check failed");
    expect(platform.isPluginActive(ID)).toBe(false);

    await platform.installPluginFromZip(ZIP);
    await platform.activatePlugin(ID);
    expect(platform.isPluginActive(ID)).toBe(true);
  },
);

test("a plugin installed by an earlier version is still activated", async () => {
  // これまでの版が残す形 (台帳・zip・展開済みファイル) をそのまま書く
  await mkdir(join(filesDir, "lib"), { recursive: true });
  await writeFile(join(filesDir, "manifest.json"), JSON.stringify(MANIFEST));
  for (const [name, source] of Object.entries(FILES)) await writeFile(join(filesDir, name), source);
  await writeFile(join(root, "data/plugins", ID, "plugin.zip"), ZIP);
  const record = { id: ID, manifest: MANIFEST, sha256: SHA256, installedAt: 1, enabled: true };
  await writeFile(
    join(root, "data/plugins/installs.json"),
    JSON.stringify({ plugins: { [ID]: record } }),
  );

  const platform = await boot();
  await platform.initPlugins();
  expect(platform.isPluginActive(ID)).toBe(true);
});
