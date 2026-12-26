import type { AccountSettings } from "@vyline/types";
import {
  loadAccountSettings,
  saveAccountSettings,
  SETUP_TOTAL_STEPS,
  updateSetup,
} from "../service/accountSettingsService.js";
import {
  AccountMid,
  createRoute,
  createRouter,
  errors,
  jsonBody,
  ok,
  optional,
  success,
  typed,
  typedBody,
  z,
} from "./openapi.js";

export const accountSettingsRouter = createRouter()
  .openapi(
    createRoute({
      method: "get",
      path: "/{mid}",
      operationId: "getAccountSettings",
      summary: "アカウントの設定を取得",
      tags: ["settings"],
      request: { params: AccountMid },
      responses: { 200: ok("設定", { settings: typed<AccountSettings>() }), ...errors },
    }),
    async (c) => {
      const { mid } = c.req.valid("param");
      return success(c, { settings: await loadAccountSettings(mid) });
    },
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/{mid}",
      operationId: "saveAccountSettings",
      summary: "アカウントの設定を保存",
      description: "送った項目だけを変える。",
      tags: ["settings"],
      request: { params: AccountMid, body: typedBody<Partial<AccountSettings>>() },
      responses: { 200: ok("保存後の設定", { settings: typed<AccountSettings>() }), ...errors },
    }),
    async (c) => {
      const { mid } = c.req.valid("param");
      const body = c.req.valid("json");
      if (body.privacy && typeof body.privacy === "object")
        body.privacy.includeMessageTextInLogs = false;
      return success(c, { settings: await saveAccountSettings(mid, body) });
    },
  )
  .openapi(
    createRoute({
      method: "patch",
      path: "/{mid}/setup",
      operationId: "updateSetup",
      summary: "初期設定の進み具合を保存",
      tags: ["settings"],
      request: {
        params: AccountMid,
        body: jsonBody({
          step: z.int().min(0).max(SETUP_TOTAL_STEPS),
          settings: optional(typed<Partial<AccountSettings>>()),
        }),
      },
      responses: { 200: ok("保存後の設定", { settings: typed<AccountSettings>() }), ...errors },
    }),
    async (c) => {
      const { mid } = c.req.valid("param");
      const body = c.req.valid("json");
      return success(c, { settings: await updateSetup(mid, body.step, body.settings ?? {}) });
    },
  );
