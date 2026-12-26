import type { Context, MiddlewareHandler } from "hono";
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
} from "../storage/subdeviceStore.js";
import { removeSubscriptionsByInstallationHash } from "../push/pushStore.js";

import { isLanAccessActive } from "./lanSubdeviceAuth.js";
import {
  createRoute,
  createRouter,
  errors,
  fail,
  jsonBody,
  ok,
  okWith,
  oneOf,
  optional,
  optionalBody,
  param,
  required,
  success,
  typed,
  z,
  type Result,
} from "./openapi.js";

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

/** 端末の管理は、この PC の画面だけに許す。 */
const requireOwner: MiddlewareHandler = (c, next) =>
  canManageSubdevices(c) ? next() : Promise.resolve(fail(c, 403, "local request required"));

export const subdeviceRouter = createRouter()
  .openapi(
    createRoute({
      method: "post",
      path: "/pairing",
      operationId: "createPairing",
      summary: "端末のペアリングを始める",
      tags: ["subdevices"],
      request: { body: jsonBody({ accountId: required(), origin: optional(z.string()) }) },
      middleware: requireOwner,
      responses: {
        200: okWith<
          Result<typeof createPairing> & { pairingUrl?: string; lanAccessRequired: boolean }
        >("ペアリング用のトークンと URL"),
        ...errors,
      },
    }),
    async (c) => {
      const body = c.req.valid("json");
      const pairing = await createPairing(body.accountId);
      const pairingUrl = buildPairingUrl(body.origin, pairing.token);
      return success(c, {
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
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/pairing/{token}",
      operationId: "getPairing",
      summary: "ペアリングが有効か確かめる",
      tags: ["subdevices"],
      request: { params: z.object({ token: param("ペアリング用のトークン") }) },
      responses: { 200: ok("期限", { expiresAt: z.number() }), ...errors },
    }),
    async (c) => {
      const pairing = await getPairing(c.req.valid("param").token);
      return pairing
        ? success(c, { expiresAt: pairing.expiresAt })
        : fail(c, 410, "pairing expired");
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/pairing/{token}/complete",
      operationId: "completePairing",
      summary: "端末のペアリングを終える",
      description: "`X-Vyline-Installation-Id` ヘッダーが必要。",
      tags: ["subdevices"],
      request: {
        params: z.object({ token: param("ペアリング用のトークン") }),
        body: optionalBody({
          name: optional(z.string()),
          platform: oneOf(["ios", "android", "web", "unknown"]),
        }),
      },
      responses: {
        200: okWith<NonNullable<Result<typeof completePairing>>>("登録した端末とセッション"),
        ...errors,
      },
    }),
    async (c) => {
      const body = c.req.valid("json");
      const deviceId = installationId(c);
      if (!isValidInstallationId(deviceId)) {
        return fail(c, 400, "valid device installation ID required");
      }
      const result = await completePairing(
        c.req.valid("param").token,
        body.name ?? "",
        body.platform ?? "unknown",
        deviceId,
      );
      return result ? success(c, { ...result }) : fail(c, 410, "pairing expired or already used");
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/",
      operationId: "listSubdevices",
      summary: "登録済みの端末の一覧",
      tags: ["subdevices"],
      middleware: requireOwner,
      responses: {
        200: ok("端末の一覧", { devices: z.array(typed<Result<typeof listSubdevices>[number]>()) }),
        ...errors,
      },
    }),
    async (c) => {
      return success(c, { devices: await listSubdevices() });
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/heartbeat",
      operationId: "heartbeatSubdevice",
      summary: "端末のセッションが有効か確かめる",
      tags: ["subdevices"],
      responses: {
        200: ok("端末", { device: typed<NonNullable<Result<typeof authenticateSubdevice>>>() }),
        ...errors,
      },
    }),
    async (c) => {
      const device = await authenticateSubdevice(bearer(c), installationId(c));
      return device ? success(c, { device }) : fail(c, 401, "unauthorized");
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{id}",
      operationId: "removeSubdevice",
      summary: "端末の登録を消す",
      tags: ["subdevices"],
      request: { params: z.object({ id: param("端末の ID") }) },
      middleware: requireOwner,
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const device = await findSubdeviceById(c.req.valid("param").id);
      const ok = await removeSubdevice(c.req.valid("param").id);
      if (ok && device?.installationIdHash) {
        // 削除した端末に新着通知が届き続けないよう購読も掃除する。
        await removeSubscriptionsByInstallationHash(device.installationIdHash);
      }
      return ok ? success(c) : fail(c, 404, "device not found");
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{id}/block",
      operationId: "blockSubdevice",
      summary: "端末をブロックする",
      tags: ["subdevices"],
      request: { params: z.object({ id: param("端末の ID") }) },
      middleware: requireOwner,
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const ok = await setSubdeviceBlocked(c.req.valid("param").id, true);
      return ok ? success(c) : fail(c, 404, "device not found");
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/{id}/block",
      operationId: "unblockSubdevice",
      summary: "端末のブロックを解除する",
      tags: ["subdevices"],
      request: { params: z.object({ id: param("端末の ID") }) },
      middleware: requireOwner,
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const ok = await setSubdeviceBlocked(c.req.valid("param").id, false);
      return ok ? success(c) : fail(c, 404, "device not found");
    },
  );
