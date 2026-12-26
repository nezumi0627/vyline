// プラグイン管理 API。プラグインのコードはバックエンドと同一権限で動くため、
// LAN モードではペアリング済み端末からも管理させず、ローカル限定にする
// (index.ts の requireLocalOnLan と同じ規則を、このルーター内で強制する)。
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
import { createRoute, createRouter, json, param, rawBody, typed, z } from "./openapi.js";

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

// このルーターの失敗の応答には `ok` が無い。
const failure = json("失敗", z.object({ error: z.string() }));
const errors = { 400: failure, 403: failure, 404: failure, 413: failure };
const plugin = typed<ReturnType<typeof toResponse>>();
const request = { params: z.object({ id: param("プラグインの ID") }) };

const router = createRouter();
router.use("*", async (c, next) => {
  if (isLanAccessActive() && c.req.header("x-vyline-local-request") !== "1") {
    return c.json({ error: "plugin management is only available from the local machine" }, 403);
  }
  await next();
});

export const pluginsApi = router
  .openapi(
    createRoute({
      method: "get",
      path: "/",
      operationId: "listPlugins",
      summary: "プラグインの一覧",
      tags: ["plugins"],
      responses: {
        200: json("プラグインの一覧", z.object({ plugins: z.array(plugin) })),
        ...errors,
      },
    }),
    async (c) => {
      const records = await listInstalledPlugins();
      return c.json({ plugins: records.map(toResponse) }, 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/install",
      operationId: "installPlugin",
      summary: "プラグインの ZIP を入れる",
      tags: ["plugins"],
      request: { body: rawBody("application/zip", "プラグインの ZIP（最大20MB）") },
      responses: {
        201: json("入れたプラグイン", z.object({ plugin, activationError: z.string().nullable() })),
        ...errors,
      },
    }),
    async (c) => {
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
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{id}/enable",
      operationId: "enablePlugin",
      summary: "プラグインを有効にする",
      tags: ["plugins"],
      request,
      responses: { 200: json("プラグイン", z.object({ plugin })), ...errors },
    }),
    async (c) => {
      try {
        const record = await setPluginEnabled(c.req.valid("param").id, true);
        await activatePlugin(record.id);
        return c.json({ plugin: toResponse(record) }, 200);
      } catch (error) {
        return c.json({ error: errorMessage(error) }, 400);
      }
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{id}/disable",
      operationId: "disablePlugin",
      summary: "プラグインを無効にする",
      tags: ["plugins"],
      request,
      responses: { 200: json("プラグイン", z.object({ plugin })), ...errors },
    }),
    async (c) => {
      try {
        const record = await setPluginEnabled(c.req.valid("param").id, false);
        await deactivatePlugin(record.id);
        return c.json({ plugin: toResponse(record) }, 200);
      } catch (error) {
        return c.json({ error: errorMessage(error) }, 400);
      }
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{id}",
      operationId: "removePlugin",
      summary: "プラグインを消す",
      tags: ["plugins"],
      request,
      responses: { 200: json("結果", z.object({ ok: z.literal(true) })), ...errors },
    }),
    async (c) => {
      try {
        const id = c.req.valid("param").id;
        if (!(await getInstalledPlugin(id)))
          return c.json({ error: `plugin not installed: ${id}` }, 404);
        await deactivatePlugin(id);
        await removeInstalledPlugin(id);
        return c.json({ ok: true as const }, 200);
      } catch (error) {
        return c.json({ error: errorMessage(error) }, 400);
      }
    },
  );
