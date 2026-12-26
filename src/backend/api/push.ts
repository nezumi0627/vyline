import { createHash } from "node:crypto";
import { Hono } from "hono";
import { addSubscription, getVapidKeys, removeSubscription } from "../push/pushStore.js";
import { jsonBody } from "./jsonBody.js";
import { isAllowedPushEndpoint } from "../push/webPush.js";
import { isValidInstallationId } from "../storage/subdeviceStore.js";

export const pushRouter = new Hono()
  .get("/:accountId/vapid-public-key", async (c) => {
    const keys = await getVapidKeys();
    return c.json({ ok: true, publicKey: keys.publicKey });
  })
  .post(
    "/:accountId/subscribe",
    jsonBody<{
      endpoint: string;
      keys: { p256dh: string; auth: string };
      hideContent?: boolean | undefined;
      mutedChatIds?: string[] | undefined;
    }>(),
    async (c) => {
      const accountId = c.req.param("accountId");
      const body = await c.req
        .json<{
          endpoint?: unknown;
          keys?: { p256dh?: unknown; auth?: unknown };
          hideContent?: unknown;
          mutedChatIds?: unknown;
        }>()
        .catch(() => null);
      const endpoint = typeof body?.endpoint === "string" ? body.endpoint : "";
      const p256dh = typeof body?.keys?.p256dh === "string" ? body.keys.p256dh : "";
      const auth = typeof body?.keys?.auth === "string" ? body.keys.auth : "";
      if (!isAllowedPushEndpoint(endpoint) || !p256dh || !auth) {
        return c.json({ ok: false, error: "invalid subscription" }, 422);
      }
      const installationId = c.req.header("x-vyline-installation-id");
      await addSubscription({
        accountId,
        endpoint,
        keys: { p256dh, auth },
        createdAt: new Date().toISOString(),
        ...(isValidInstallationId(installationId)
          ? {
              installationIdHash: createHash("sha256").update(installationId).digest("hex"),
            }
          : {}),
        ...(typeof body?.hideContent === "boolean" ? { hideContent: body.hideContent } : {}),
        ...(Array.isArray(body?.mutedChatIds)
          ? {
              mutedChatIds: body.mutedChatIds
                .filter((id): id is string => typeof id === "string" && id.length <= 200)
                .slice(0, 1000),
            }
          : {}),
      });
      return c.json({ ok: true });
    },
  )
  .post("/:accountId/unsubscribe", jsonBody<{ endpoint: string }>(), async (c) => {
    const accountId = c.req.param("accountId");
    const body = await c.req.json<{ endpoint?: unknown }>().catch(() => null);
    const endpoint = typeof body?.endpoint === "string" ? body.endpoint : "";
    if (!endpoint) return c.json({ ok: false, error: "invalid endpoint" }, 422);
    await removeSubscription(accountId, endpoint);
    return c.json({ ok: true });
  });
