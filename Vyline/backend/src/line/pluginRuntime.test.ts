import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginContext, VylinePlugin } from "@vyline/plugin-sdk";
import { deactivatePluginsForAccount } from "./pluginManager.js";
import {
  activatePlugin,
  activePluginIdsFor,
  dispatchPluginMessage,
  deactivatePlugin,
  isPluginActive,
  withPluginLifecycleTimeout,
} from "./pluginRuntime.js";

const previousDataDir = process.env.VYLINE_DATA_DIR;
let dataDir: string;

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "vyline-plugin-runtime-"));
  process.env.VYLINE_DATA_DIR = dataDir;
});

afterAll(async () => {
  if (previousDataDir === undefined) {
    // biome-ignore lint/performance/noDelete: assigning undefined recreates the data-dir bug as a literal path.
    delete process.env.VYLINE_DATA_DIR;
  } else process.env.VYLINE_DATA_DIR = previousDataDir;
  await rm(dataDir, { recursive: true, force: true });
});

describe("plugin runtime lifecycle", () => {
  it("bounds a stuck plugin lifecycle without waiting forever", async () => {
    await expect(withPluginLifecycleTimeout(() => new Promise<void>(() => {}), 1)).rejects.toThrow(
      "plugin lifecycle timed out",
    );
  });

  it("keeps the activation context and calls deactivate when disabled", async () => {
    const accountId = `test-account-${crypto.randomUUID()}`;
    const pluginId = `test-plugin-${crypto.randomUUID()}`;
    let activatedContext: PluginContext | undefined;
    let deactivatedContext: PluginContext | undefined;
    const plugin: VylinePlugin = {
      manifest: { id: pluginId, name: "Lifecycle test", version: "1.0.0" },
      activate(context) {
        activatedContext = context;
      },
      deactivate(context) {
        deactivatedContext = context;
      },
    };

    expect(await activatePlugin(accountId, pluginId, "unused", [], plugin)).toBeTrue();
    expect(isPluginActive(accountId, pluginId)).toBeTrue();

    await deactivatePlugin(accountId, pluginId);

    expect(isPluginActive(accountId, pluginId)).toBeFalse();
    expect(deactivatedContext).toBe(activatedContext);
  });

  it("shares concurrent activation for the same account and plugin", async () => {
    const accountId = `test-account-${crypto.randomUUID()}`;
    const pluginId = `test-plugin-${crypto.randomUUID()}`;
    let activateCount = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const plugin: VylinePlugin = {
      manifest: { id: pluginId, name: "Concurrent activation test", version: "1.0.0" },
      async activate() {
        activateCount += 1;
        await gate;
      },
      deactivate() {},
    };

    const first = activatePlugin(accountId, pluginId, "unused", [], plugin);
    const second = activatePlugin(accountId, pluginId, "unused", [], plugin);
    release();
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(activateCount).toBe(1);
    await deactivatePlugin(accountId, pluginId);
  });

  it("lists only active plugins for an account so logout can release them", async () => {
    const accountId = `test-account-${crypto.randomUUID()}`;
    const pluginId = `test-plugin-${crypto.randomUUID()}`;
    const plugin: VylinePlugin = {
      manifest: { id: pluginId, name: "Active list test", version: "1.0.0" },
      activate() {},
      deactivate() {},
    };

    expect(await activatePlugin(accountId, pluginId, "unused", [], plugin)).toBeTrue();
    expect(activePluginIdsFor(accountId)).toEqual([pluginId]);
    await deactivatePluginsForAccount(accountId);
    expect(activePluginIdsFor(accountId)).toEqual([]);
  });

  it("isolates rejected async message handlers", async () => {
    const accountId = `test-account-${crypto.randomUUID()}`;
    const pluginId = `test-plugin-${crypto.randomUUID()}`;
    let handled = false;
    const plugin: VylinePlugin = {
      manifest: { id: pluginId, name: "Async handler test", version: "1.0.0" },
      activate(context) {
        context.messages.on("message", async () => {
          handled = true;
          throw new Error("expected plugin failure");
        });
      },
      deactivate() {},
    };

    expect(
      await activatePlugin(accountId, pluginId, "unused", ["messages:read"], plugin),
    ).toBeTrue();
    dispatchPluginMessage(accountId, {
      id: "message-1",
      chatId: "chat-1",
      contentType: "NONE",
      createdAt: Date.now(),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handled).toBeTrue();
    await deactivatePlugin(accountId, pluginId);
  });

  it("bounds message handler registrations per plugin", async () => {
    const accountId = `test-account-${crypto.randomUUID()}`;
    const pluginId = `test-plugin-${crypto.randomUUID()}`;
    let calls = 0;
    const plugin: VylinePlugin = {
      manifest: { id: pluginId, name: "Handler limit test", version: "1.0.0" },
      activate(context) {
        for (let i = 0; i < 65; i += 1) {
          context.messages.on("message", () => {
            calls += 1;
          });
        }
      },
      deactivate() {},
    };

    expect(
      await activatePlugin(accountId, pluginId, "unused", ["messages:read"], plugin),
    ).toBeTrue();
    dispatchPluginMessage(accountId, {
      id: "message-1",
      chatId: "chat-1",
      contentType: "text",
      createdAt: Date.now(),
    });

    expect(calls).toBe(64);
    await deactivatePlugin(accountId, pluginId);
  });

  it("rejects oversized plugin settings before writing them", async () => {
    const accountId = `test-account-${crypto.randomUUID()}`;
    const pluginId = `test-plugin-${crypto.randomUUID()}`;
    let context: PluginContext | undefined;
    const plugin: VylinePlugin = {
      manifest: { id: pluginId, name: "Settings limit test", version: "1.0.0" },
      activate(next) {
        context = next;
      },
      deactivate() {},
    };

    expect(
      await activatePlugin(accountId, pluginId, "unused", ["settings:write"], plugin),
    ).toBeTrue();
    await expect(context!.settings.set("large", "x".repeat(256 * 1024))).rejects.toThrow(
      "plugin settings exceed",
    );
    await deactivatePlugin(accountId, pluginId);
  });

  it("serializes concurrent settings updates for one plugin", async () => {
    const accountId = `test-account-${crypto.randomUUID()}`;
    const pluginId = `test-plugin-${crypto.randomUUID()}`;
    let context: PluginContext | undefined;
    const plugin: VylinePlugin = {
      manifest: { id: pluginId, name: "Settings lock test", version: "1.0.0" },
      activate(next) {
        context = next;
      },
      deactivate() {},
    };

    expect(
      await activatePlugin(
        accountId,
        pluginId,
        "unused",
        ["settings:read", "settings:write"],
        plugin,
      ),
    ).toBeTrue();
    await Promise.all([context!.settings.set("first", 1), context!.settings.set("second", 2)]);
    await expect(context!.settings.get("first", 0)).resolves.toBe(1);
    await expect(context!.settings.get("second", 0)).resolves.toBe(2);
    await deactivatePlugin(accountId, pluginId);
  });
});
