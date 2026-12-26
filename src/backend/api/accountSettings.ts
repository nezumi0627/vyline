import type { Preferences } from "@vyline/types";
import {
  loadAccountSettings,
  saveAccountSettings,
  SETUP_TOTAL_STEPS,
  updateSetup,
} from "../service/accountSettingsService.js";
import {
  AccountSettingsPatchSchema,
  AccountSettingsSchema,
} from "../service/accountSettingsSchema.js";
import {
  ChatImage,
  PreferencesSchema,
  StoredPreferencesSchema,
} from "../service/preferencesSchema.js";
import {
  chatImageUpdatedAt,
  importPreferences,
  loadChatImage,
  loadPreferences,
  savePreferences,
  saveChatImage,
} from "../service/preferencesService.js";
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
  z,
} from "./openapi.js";

const preferencesResponse = {
  200: ok("画面の設定。保存していない項目は無い", {
    preferences: PreferencesSchema,
    chatImageUpdatedAt: z.number().nullable().openapi({ description: "背景画像を保存した時刻" }),
  }),
  ...errors,
};

export const accountSettingsRouter = createRouter()
  .openapi(
    createRoute({
      method: "get",
      path: "/{mid}",
      operationId: "getAccountSettings",
      summary: "アカウントの設定を取得",
      tags: ["settings"],
      request: { params: AccountMid },
      responses: { 200: ok("設定", { settings: AccountSettingsSchema }), ...errors },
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
      description: "送った項目だけを変える。`theme` などの中で省いた項目は、既定値に戻る。",
      tags: ["settings"],
      request: { params: AccountMid, body: jsonBody(AccountSettingsPatchSchema.shape) },
      responses: { 200: ok("保存後の設定", { settings: AccountSettingsSchema }), ...errors },
    }),
    async (c) => {
      const { mid } = c.req.valid("param");
      return success(c, { settings: await saveAccountSettings(mid, c.req.valid("json")) });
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
          settings: optional(AccountSettingsPatchSchema),
        }),
      },
      responses: { 200: ok("保存後の設定", { settings: AccountSettingsSchema }), ...errors },
    }),
    async (c) => {
      const { mid } = c.req.valid("param");
      const body = c.req.valid("json");
      return success(c, { settings: await updateSetup(mid, body.step, body.settings ?? {}) });
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{mid}/preferences",
      operationId: "getPreferences",
      summary: "画面の設定を取得",
      tags: ["settings"],
      request: { params: AccountMid },
      responses: preferencesResponse,
    }),
    (c) => {
      const { mid } = c.req.valid("param");
      return success(c, {
        preferences: loadPreferences(mid),
        chatImageUpdatedAt: chatImageUpdatedAt(mid),
      });
    },
  )
  .openapi(
    createRoute({
      method: "patch",
      path: "/{mid}/preferences",
      operationId: "savePreferences",
      summary: "画面の設定を保存",
      description: "送った項目だけを変える。`chats` の中も、トークと項目ごとに変える。",
      tags: ["settings"],
      request: { params: AccountMid, body: jsonBody(PreferencesSchema.shape) },
      responses: preferencesResponse,
    }),
    (c) => {
      const { mid } = c.req.valid("param");
      return success(c, {
        preferences: savePreferences(mid, c.req.valid("json")),
        chatImageUpdatedAt: chatImageUpdatedAt(mid),
      });
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/{mid}/preferences/import",
      operationId: "importPreferences",
      summary: "ブラウザに保存していた設定を写す",
      description:
        "`preferences` は `PATCH` の本文と同じ形。もう保存してある項目は変えず、形に合わない項目は飛ばす。既読を送らない設定だけは、前に写した値より優先する。",
      tags: ["settings"],
      request: { params: AccountMid, body: jsonBody({ preferences: typed<Preferences>() }) },
      responses: preferencesResponse,
    }),
    (c) => {
      const { mid } = c.req.valid("param");
      return success(c, {
        preferences: importPreferences(
          mid,
          StoredPreferencesSchema.parse(c.req.valid("json").preferences),
        ),
        chatImageUpdatedAt: chatImageUpdatedAt(mid),
      });
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/{mid}/chat-image",
      operationId: "getChatImage",
      summary: "トークの背景画像を取得",
      tags: ["settings"],
      request: { params: AccountMid },
      responses: {
        200: ok("背景画像", { image: ChatImage, updatedAt: z.number().nullable() }),
        ...errors,
      },
    }),
    (c) => success(c, loadChatImage(c.req.valid("param").mid)),
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/{mid}/chat-image",
      operationId: "saveChatImage",
      summary: "トークの背景画像を保存",
      tags: ["settings"],
      request: {
        params: AccountMid,
        body: jsonBody({
          image: ChatImage,
          onlyMissing: optional(z.boolean()).openapi({
            description: "`true` なら、もう保存してあるときは変えない",
          }),
        }),
      },
      responses: { 200: ok("保存した時刻", { updatedAt: z.number().nullable() }), ...errors },
    }),
    (c) => {
      const { image, onlyMissing } = c.req.valid("json");
      return success(c, {
        updatedAt: saveChatImage(c.req.valid("param").mid, image, onlyMissing),
      });
    },
  );
