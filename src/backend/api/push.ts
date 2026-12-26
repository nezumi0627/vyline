import { createHash } from "node:crypto";
import { addSubscription, getVapidKeys, removeSubscription } from "../push/pushStore.js";
import { isAllowedPushEndpoint } from "../push/webPush.js";
import { isValidInstallationId } from "../storage/subdeviceStore.js";
import {
  Account,
  createRoute,
  createRouter,
  errors,
  jsonBody,
  object,
  ok,
  optional,
  required,
  success,
  z,
} from "./openapi.js";

export const pushRouter = createRouter()
  .openapi(
    createRoute({
      method: "get",
      path: "/{accountId}/vapid-public-key",
      operationId: "getVapidPublicKey",
      summary: "プッシュ通知の公開鍵を取得",
      tags: ["push"],
      request: { params: Account },
      responses: { 200: ok("公開鍵", { publicKey: z.string() }), ...errors },
    }),
    async (c) => {
      const keys = await getVapidKeys();
      return success(c, { publicKey: keys.publicKey });
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/subscribe",
      operationId: "subscribePush",
      summary: "プッシュ通知の購読を登録",
      tags: ["push"],
      request: {
        params: Account,
        body: jsonBody({
          endpoint: z.string().refine(isAllowedPushEndpoint, "invalid subscription"),
          keys: object({ p256dh: required(), auth: required() }),
          hideContent: optional(z.boolean()),
          mutedChatIds: optional(z.array(z.string())),
        }),
      },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      const { accountId } = c.req.valid("param");
      const { endpoint, keys, hideContent, mutedChatIds } = c.req.valid("json");
      const installationId = c.req.header("x-vyline-installation-id");
      await addSubscription({
        accountId,
        endpoint,
        keys: { p256dh: keys.p256dh, auth: keys.auth },
        createdAt: new Date().toISOString(),
        ...(isValidInstallationId(installationId)
          ? {
              installationIdHash: createHash("sha256").update(installationId).digest("hex"),
            }
          : {}),
        ...(hideContent !== undefined && { hideContent }),
        ...(mutedChatIds && {
          mutedChatIds: mutedChatIds.filter((id) => id.length <= 200).slice(0, 1000),
        }),
      });
      return success(c);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{accountId}/unsubscribe",
      operationId: "unsubscribePush",
      summary: "プッシュ通知の購読を解除",
      tags: ["push"],
      request: { params: Account, body: jsonBody({ endpoint: required() }) },
      responses: { 200: ok("結果"), ...errors },
    }),
    async (c) => {
      await removeSubscription(c.req.valid("param").accountId, c.req.valid("json").endpoint);
      return success(c);
    },
  );
