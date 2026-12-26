import { mkdtempSync, rmSync } from "node:fs";
import { access, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "bun:test";
import type { PluginMessage } from "@vyline-dev/plugin-sdk";

// 保存先は読み込み時の作業フォルダーで決まるので、その間だけ一時フォルダーへ移る。
const root = mkdtempSync(join(tmpdir(), "vyline-plugins-"));
const cwd = process.cwd();
async function loadPlatform(): Promise<typeof import("./pluginPlatform.js")> {
  process.chdir(root);
  try {
    return await import(`./pluginPlatform.ts?test=${crypto.randomUUID()}`);
  } finally {
    process.chdir(cwd);
  }
}
const platform = await loadPlatform();

const received: string[] = [];
Object.assign(globalThis, { pluginTestReceived: received });

afterAll(() => {
  Reflect.deleteProperty(globalThis, "pluginTestReceived");
  rmSync(root, { recursive: true, force: true });
});

const RECORD_MESSAGES = (name: string) =>
  `export default { activate(ctx) {
    globalThis.pluginTestReceived.push("${name}:started");
    ctx.onMessage((m) => { globalThis.pluginTestReceived.push("${name}:" + m.text); });
  } };`;

/** Bun.Archive は `../` を取り除いて書くので、同じ長さの名前で作ってから書き換える。 */
function withParentPaths(zip: Uint8Array): Uint8Array<ArrayBuffer> {
  const bytes = Buffer.from(zip).toString("latin1").replaceAll("__/", "../");
  return new Uint8Array(Buffer.from(bytes, "latin1"));
}

function pluginZip(
  id: string,
  source: string,
  options: { permissions?: string[]; files?: Record<string, string> } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const files = {
    "manifest.json": JSON.stringify({
      id,
      name: id,
      version: "1.0.0",
      main: "index.js",
      permissions: options.permissions ?? ["messages:read"],
    }),
    "index.js": source,
    ...options.files,
  };
  return new Bun.Archive(files, { format: "zip" }).bytes();
}

function deliver(text: string): string[] {
  received.length = 0;
  const message: PluginMessage = {
    id: "1",
    chatId: "c",
    authorId: "u",
    text,
    contentType: "NONE",
    createdAt: 0,
  };
  platform.dispatchInstalledPluginMessage("account", message);
  return [...received];
}

async function start(id: string, source: string, permissions?: string[]) {
  await platform.installPluginFromZip(
    await pluginZip(id, source, permissions ? { permissions } : {}),
  );
  await platform.activatePlugin(id);
}

test("a plugin receives messages until it is disabled", async () => {
  await start("echo", RECORD_MESSAGES("echo"));
  expect(deliver("one")).toEqual(["echo:one"]);

  await platform.setPluginEnabled("echo", false);
  await platform.deactivatePlugin("echo");
  expect(deliver("two")).toEqual([]);
  // 次の起動でも、無効なプラグインのコードは動かさない
  await platform.initPlugins();
  expect(received).toEqual([]);
});

test("a plugin whose stored zip was replaced is not activated", async () => {
  await platform.installPluginFromZip(await pluginZip("swapped", RECORD_MESSAGES("original")));
  await writeFile(
    join(root, "data/plugins/swapped/plugin.zip"),
    await pluginZip("swapped", RECORD_MESSAGES("replaced")),
  );
  await expect(platform.activatePlugin("swapped")).rejects.toThrow("integrity check failed");
  expect(platform.isPluginActive("swapped")).toBe(false);
});

test("a plugin can use only the permissions it declares", async () => {
  await expect(start("nosy", RECORD_MESSAGES("nosy"), [])).rejects.toThrow("messages:read");
  const readSetting = "export default { activate: (ctx) => ctx.settings.get('x') };";
  await expect(start("reader", readSetting, ["settings:write"])).rejects.toThrow("settings:read");
  const writeSetting = "export default { activate: (ctx) => ctx.settings.set('x', 1) };";
  await expect(start("writer", writeSetting, ["settings:read"])).rejects.toThrow("settings:write");
  expect(deliver("secret")).toEqual([]);
});

test("a package cannot write outside its own folder", async () => {
  const zip = await pluginZip("escape", RECORD_MESSAGES("escape"), {
    files: { "__/__/outside.js": "" },
  });
  await expect(platform.installPluginFromZip(withParentPaths(zip))).rejects.toThrow("unsafe path");
  expect(await platform.getInstalledPlugin("escape")).toBeNull();
  await expect(access(join(root, "data/outside.js"))).rejects.toThrow();
});

test("a package that declares a huge extracted size is refused before extraction", async () => {
  const zip = await pluginZip("bomb", RECORD_MESSAGES("bomb"));
  const view = new DataView(zip.buffer, zip.byteOffset);
  const directory = view.getUint32(zip.length - 22 + 16, true);
  view.setUint32(directory + 24, 60 * 1024 * 1024, true);
  await expect(platform.installPluginFromZip(zip)).rejects.toThrow("too large");
});

test("a failed update leaves the running version in place", async () => {
  await start("stable", RECORD_MESSAGES("v1"));
  const broken = await pluginZip("stable", "", { files: { "__/x.js": "" } });
  await expect(platform.installPluginFromZip(withParentPaths(broken))).rejects.toThrow(
    "unsafe path",
  );
  expect(deliver("hi")).toEqual(["v1:hi"]);

  await start("stable", RECORD_MESSAGES("v2"));
  expect(deliver("hi")).toEqual(["v2:hi"]);
});

test("one failing plugin does not stop the others", async () => {
  const failing = `export default { activate(ctx) {
    ctx.onMessage(() => { throw new Error("sync"); });
    ctx.onMessage(async () => { throw new Error("async"); });
  } };`;
  await start("a-failing", failing);
  await start("b-healthy", RECORD_MESSAGES("healthy"));
  expect(deliver("hi")).toContain("healthy:hi");
});

test("the installed plugins survive a restart", async () => {
  await platform.installPluginFromZip(await pluginZip("kept", RECORD_MESSAGES("kept")));
  await platform.setPluginEnabled("kept", false);

  const restarted = await loadPlatform();
  expect(await restarted.listInstalledPlugins()).toEqual(await platform.listInstalledPlugins());
  expect(await restarted.getInstalledPlugin("kept")).toMatchObject({ id: "kept", enabled: false });

  await restarted.removeInstalledPlugin("kept");
  expect(await (await loadPlatform()).getInstalledPlugin("kept")).toBeNull();
});

test.each([true, false])("an inherited property is not a plugin (enabled: %p)", async (enabled) => {
  try {
    for (const id of ["__proto__", "constructor", "toString"]) {
      await expect(platform.setPluginEnabled(id, enabled)).rejects.toThrow("not installed");
      expect(await platform.getInstalledPlugin(id)).toBeNull();
    }
    expect("enabled" in {}).toBe(false);
  } finally {
    // 失敗したときに、ほかのテストまで壊さない
    Reflect.deleteProperty(Object.prototype, "enabled");
  }
});
