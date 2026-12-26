// プラグイン管理 API。プラグインのコードはバックエンドと同一権限で動くため、
// LAN モードではペアリング済み端末からも管理させず、ローカル限定にする
// (index.ts の requireLocalOnLan と同じ規則を、このルーター内で強制する)。
import { Hono } from "hono";
import {
  activatePlugin,
  deactivatePlugin,
  getInstalledPlugin,
  installPluginFromZip,
  isPluginActive,
  listInstalledPlugins,
  MAX_ZIP_BYTES,
  removeInstalledPlugin,
  setPluginEnabled,
  type InstalledPluginRecord,
} from "../line/pluginPlatform.js";
import { readLimitedBytes } from "./requestLimits.js";

import { isLanAccessActive } from "./lanSubdeviceAuth.js";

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

export const pluginsApi = new Hono()
  .use("*", async (c, next) => {
    if (isLanAccessActive() && c.req.header("x-vyline-local-request") !== "1") {
      return c.json({ error: "plugin management is only available from the local machine" }, 403);
    }
    await next();
  })
  .get("/", async (c) => {
    const records = await listInstalledPlugins();
    return c.json({ plugins: records.map(toResponse) });
  })
  .post("/install", async (c) => {
    try {
      // S-02: 申告 content-length だけでは偽装・欠落を防げないため、
      // ストリーミング読取で 20MB を超えた時点で打ち切る。
      const bytes = await readLimitedBytes(c, MAX_ZIP_BYTES);
      if (!bytes) {
        return c.json({ error: "plugin zip is too large (max 20MB)" }, 413);
      }
      const record = await installPluginFromZip(bytes);
      let activationError: string | null = null;
      if (record.enabled) {
        try {
          await activatePlugin(record.id);
        } catch (error) {
          activationError = errorMessage(error);
        }
      }
      return c.json({ plugin: toResponse(record), activationError }, 201);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  })
  .post("/:id/enable", async (c) => {
    try {
      const record = await setPluginEnabled(c.req.param("id"), true);
      await activatePlugin(record.id);
      return c.json({ plugin: toResponse(record) });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  })
  .post("/:id/disable", async (c) => {
    try {
      const record = await setPluginEnabled(c.req.param("id"), false);
      await deactivatePlugin(record.id);
      return c.json({ plugin: toResponse(record) });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  })
  .delete("/:id", async (c) => {
    try {
      const id = c.req.param("id");
      if (!(await getInstalledPlugin(id)))
        return c.json({ error: `plugin not installed: ${id}` }, 404);
      await deactivatePlugin(id);
      await removeInstalledPlugin(id);
      return c.json({ ok: true });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });
