// プラグイン管理 API。インストールは端末ローカル操作のため、LAN モードでは
// ローカル限定側に置く (scopedAccount の対象外 = ローカル以外からは到達不可)。
import { Hono } from "hono";
import {
  activatePlugin,
  deactivatePlugin,
  getInstalledPlugin,
  installPluginFromZip,
  isPluginActive,
  listInstalledPlugins,
  removeInstalledPlugin,
  setPluginEnabled,
  type InstalledPluginRecord,
} from "../line/pluginPlatform.js";

export const pluginsApi = new Hono();

function toResponse(record: InstalledPluginRecord) {
  return {
    id: record.id,
    name: record.manifest.name,
    version: record.manifest.version,
    description: record.manifest.description ?? null,
    author: record.manifest.author ?? null,
    createdAt: record.manifest.createdAt ?? null,
    license: record.manifest.license ?? null,
    permissions: record.manifest.permissions,
    sha256: record.sha256,
    installedAt: record.installedAt,
    enabled: record.enabled,
    active: isPluginActive(record.id),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "plugin operation failed";
}

pluginsApi.get("/", async (c) => {
  const records = await listInstalledPlugins();
  return c.json({ plugins: records.map(toResponse) });
});

pluginsApi.post("/install", async (c) => {
  try {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const record = await installPluginFromZip(bytes);
    let activationError: string | null = null;
    try {
      await activatePlugin(record.id);
    } catch (error) {
      activationError = errorMessage(error);
    }
    return c.json({ plugin: toResponse(record), activationError }, 201);
  } catch (error) {
    return c.json({ error: errorMessage(error) }, 400);
  }
});

pluginsApi.post("/:id/enable", async (c) => {
  try {
    const record = await setPluginEnabled(c.req.param("id"), true);
    await activatePlugin(record.id);
    return c.json({ plugin: toResponse(record) });
  } catch (error) {
    return c.json({ error: errorMessage(error) }, 400);
  }
});

pluginsApi.post("/:id/disable", async (c) => {
  try {
    const record = await setPluginEnabled(c.req.param("id"), false);
    await deactivatePlugin(record.id);
    return c.json({ plugin: toResponse(record) });
  } catch (error) {
    return c.json({ error: errorMessage(error) }, 400);
  }
});

pluginsApi.delete("/:id", async (c) => {
  try {
    const id = c.req.param("id");
    if (!(await getInstalledPlugin(id))) return c.json({ error: `plugin not installed: ${id}` }, 404);
    await deactivatePlugin(id);
    await removeInstalledPlugin(id);
    return c.json({ ok: true });
  } catch (error) {
    return c.json({ error: errorMessage(error) }, 400);
  }
});
