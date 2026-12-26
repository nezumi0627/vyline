/**
 * api/accountSettingsSchema.ts — アカウントごとの設定の形
 *
 * 型 (`AccountSettings`) も仕様もここから出す。画面は型だけを使う。
 */
import { object, optional, z } from "./openapi.js";

const sections = {
  setup: { completed: z.boolean(), step: z.number(), completedAt: optional(z.string()) },
  theme: { preset: z.string(), mode: z.enum(["system", "light", "dark"]) },
  notifications: { enabled: z.boolean(), sounds: z.boolean() },
  storage: {
    mediaPath: optional(z.string()),
    cachePath: optional(z.string()),
    autoDownload: z.boolean(),
  },
  privacy: {
    showReadReceipts: z.boolean(),
    includeMessageTextInLogs: z
      .boolean()
      .openapi({ description: "`true` を送っても `false` で保存する" })
      .transform(() => false as const),
  },
  debug: {
    enabled: z.boolean(),
    retentionDays: z.number(),
    level: z.enum(["error", "warn", "info", "debug"]),
    allowAutoShare: z.boolean(),
  },
  handoff: { lastImportedAt: optional(z.string()), lastExportedAt: optional(z.string()) },
  performance: { reducedMotion: z.boolean(), maxCachedMessages: z.number() },
  layout: { initialTab: z.enum(["home", "chat", "settings"]), compact: z.boolean() },
  auth: { tokenRefreshLeadSeconds: z.number() },
};
const top = {
  schemaVersion: z
    .number()
    .openapi({ description: "どの値を送っても `1` で保存する" })
    .transform(() => 1 as const),
  displayName: z.string(),
  tosAcceptedAt: optional(z.string()),
};

export const AccountSettingsSchema = object({
  ...top,
  setup: object(sections.setup),
  theme: object(sections.theme),
  notifications: object(sections.notifications),
  storage: object(sections.storage),
  privacy: object(sections.privacy),
  debug: object(sections.debug),
  handoff: object(sections.handoff),
  performance: object(sections.performance),
  layout: object(sections.layout),
  auth: object(sections.auth),
}).openapi("AccountSettings");

/** どの項目も省ける `object()`。 */
const partial = <T extends z.ZodRawShape>(shape: T) =>
  object(
    Object.fromEntries(
      Object.entries(shape).map(([key, value]) => [key, optional(value as z.ZodType)]),
    ) as unknown as { [K in keyof T]: ReturnType<typeof optional<T[K] & z.ZodType>> },
  );

/** 保存するときの本文。変える項目だけを送れる。 */
export const AccountSettingsPatchSchema = object({
  ...partial(top).shape,
  setup: optional(partial(sections.setup)),
  theme: optional(partial(sections.theme)),
  notifications: optional(partial(sections.notifications)),
  storage: optional(partial(sections.storage)),
  privacy: optional(partial(sections.privacy)),
  debug: optional(partial(sections.debug)),
  handoff: optional(partial(sections.handoff)),
  performance: optional(partial(sections.performance)),
  layout: optional(partial(sections.layout)),
  auth: optional(partial(sections.auth)),
});

export type AccountSettings = z.output<typeof AccountSettingsSchema>;
export type AccountSettingsPatch = z.output<typeof AccountSettingsPatchSchema>;
