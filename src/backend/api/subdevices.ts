import { Hono } from "hono";
import type { Context } from "hono";
import { networkInterfaces } from "node:os";
import {
  authenticateSubdevice,
  completePairing,
  createPairing,
  findSubdeviceById,
  getPairing,
  isValidInstallationId,
  listSubdevices,
  removeSubdevice,
  setSubdeviceBlocked,
  type Subdevice,
} from "../storage/subdeviceStore.js";
import { removeSubscriptionsByInstallationHash } from "../push/pushStore.js";

import { jsonBody } from "./jsonBody.js";
import { isLanAccessActive } from "./lanSubdeviceAuth.js";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function isLanAccessEnabled() {
  return isLanAccessActive();
}

function canManageSubdevices(c: Context) {
  // A paired browser must not gain owner permissions by combining a bearer
  // session with the local-request marker.
  if (bearer(c)) return false;
  return !isLanAccessEnabled() || c.req.header("x-vyline-local-request") === "1";
}

function getLanHost(): string | null {
  const configured = process.env.VYLINE_PUBLIC_HOST?.trim();
  if (configured) return configured;

  const addresses = Object.values(networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .filter((entry) => entry.family === "IPv4" && !entry.internal)
    .map((entry) => entry.address);
  return (
    addresses.find((address) => /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address)) ??
    addresses[0] ??
    null
  );
}

/** localhost で開いたPC画面からでも、LAN上で開けるQR URLを作る。 */
export function buildPairingUrl(origin: string | undefined, token: string): string | undefined {
  if (!origin) return undefined;

  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (LOOPBACK_HOSTS.has(url.hostname)) {
      // 開発サーバー/backend が loopback 待受のままでは、LAN IP の QR を発行しても
      // スマホからページ/APIへ到達できない。壊れたQRを返さずUI側で案内する。
      if (!isLanAccessEnabled()) return undefined;
      const lanHost = getLanHost();
      if (!lanHost) return undefined;
      url.hostname = lanHost;
    }
    url.pathname = "/subdevice";
    url.search = `?pairing=${encodeURIComponent(token)}`;
    url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

function bearer(c: { req: { header(name: string): string | undefined } }) {
  const value = c.req.header("authorization") ?? "";
  return value.startsWith("Bearer ") ? value.slice(7).trim() : "";
}

function installationId(c: { req: { header(name: string): string | undefined } }) {
  return c.req.header("x-vyline-installation-id");
}

export const subdeviceRouter = new Hono()
  .post("/pairing", jsonBody<{ accountId: string; origin?: string | undefined }>(), async (c) => {
    if (!canManageSubdevices(c)) {
      return c.json({ ok: false, error: "local request required" }, 403);
    }

    const body = await c.req
      .json<{ accountId?: string; origin?: string }>()
      .catch((): { accountId?: string; origin?: string } => ({}));
    if (!body.accountId) return c.json({ ok: false, error: "accountId required" }, 400);
    const pairing = await createPairing(body.accountId);
    const pairingUrl = buildPairingUrl(body.origin, pairing.token);
    return c.json({
      ok: true,
      ...pairing,
      pairingUrl,
      lanAccessRequired:
        Boolean(body.origin) &&
        (() => {
          try {
            return LOOPBACK_HOSTS.has(new URL(body.origin!).hostname) && !isLanAccessEnabled();
          } catch {
            return false;
          }
        })(),
    });
  })
  .get("/pairing/:token", async (c) => {
    const pairing = await getPairing(c.req.param("token"));
    return pairing
      ? c.json({ ok: true, expiresAt: pairing.expiresAt })
      : c.json({ ok: false, error: "pairing expired" }, 410);
  })
  .post(
    "/pairing/:token/complete",
    jsonBody<{ name: string; platform: Subdevice["platform"] }>(),
    async (c) => {
      const body = await c.req
        .json<{ name?: string; platform?: Subdevice["platform"] }>()
        .catch((): { name?: string; platform?: Subdevice["platform"] } => ({}));
      const platform = ["ios", "android", "web", "unknown"].includes(body.platform ?? "")
        ? body.platform!
        : "unknown";
      const deviceId = installationId(c);
      if (!isValidInstallationId(deviceId)) {
        return c.json({ ok: false, error: "valid device installation ID required" }, 400);
      }
      const result = await completePairing(
        c.req.param("token"),
        body.name ?? "",
        platform,
        deviceId,
      );
      return result
        ? c.json({ ok: true, ...result })
        : c.json({ ok: false, error: "pairing expired or already used" }, 410);
    },
  )
  .get("/", async (c) => {
    if (!canManageSubdevices(c)) {
      return c.json({ ok: false, error: "local request required" }, 403);
    }
    return c.json({ ok: true, devices: await listSubdevices() });
  })
  .post("/heartbeat", async (c) => {
    const device = await authenticateSubdevice(bearer(c), installationId(c));
    return device
      ? c.json({ ok: true, device })
      : c.json({ ok: false, error: "unauthorized" }, 401);
  })
  .delete("/:id", async (c) => {
    if (!canManageSubdevices(c)) {
      return c.json({ ok: false, error: "local request required" }, 403);
    }
    const device = await findSubdeviceById(c.req.param("id"));
    const ok = await removeSubdevice(c.req.param("id"));
    if (ok && device?.installationIdHash) {
      // 削除した端末に新着通知が届き続けないよう購読も掃除する。
      await removeSubscriptionsByInstallationHash(device.installationIdHash);
    }
    return c.json({ ok, error: ok ? undefined : "device not found" }, ok ? 200 : 404);
  })
  .post("/:id/block", async (c) => {
    if (!canManageSubdevices(c)) {
      return c.json({ ok: false, error: "local request required" }, 403);
    }
    const ok = await setSubdeviceBlocked(c.req.param("id"), true);
    return c.json({ ok, error: ok ? undefined : "device not found" }, ok ? 200 : 404);
  })
  .delete("/:id/block", async (c) => {
    if (!canManageSubdevices(c)) {
      return c.json({ ok: false, error: "local request required" }, 403);
    }
    const ok = await setSubdeviceBlocked(c.req.param("id"), false);
    return c.json({ ok, error: ok ? undefined : "device not found" }, ok ? 200 : 404);
  });
