/**
 * service/accountSettingsSchema.ts — アカウントごとの設定の形
 *
 * 型 (`AccountSettings`) も仕様もここから出す。画面は型だけを使う。
 */
import { object, optional, z } from "../schema.js";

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

/** どの項目も省ける形。`item` で、それぞれの項目の受け方を決める。 */
const partial = <T extends z.ZodRawShape>(shape: T, item: typeof optional) =>
  object(
    Object.fromEntries(
      Object.entries(shape).map(([key, value]) => [key, item(value as z.ZodType)]),
    ) as unknown as { [K in keyof T]: ReturnType<typeof optional<T[K] & z.ZodType>> },
  );
const patch = (item: typeof optional) =>
  object({
    ...partial(top, item).shape,
    setup: item(partial(sections.setup, item)),
    theme: item(partial(sections.theme, item)),
    notifications: item(partial(sections.notifications, item)),
    storage: item(partial(sections.storage, item)),
    privacy: item(partial(sections.privacy, item)),
    debug: item(partial(sections.debug, item)),
    handoff: item(partial(sections.handoff, item)),
    performance: item(partial(sections.performance, item)),
    layout: item(partial(sections.layout, item)),
    auth: item(partial(sections.auth, item)),
  });

/** 保存するときの本文。変える項目だけを送れる。 */
export const AccountSettingsPatchSchema = patch(optional);

/** 保存済みの設定。形に合わない項目だけを、無かったことにする。 */
export const StoredAccountSettingsSchema = patch(((schema: z.ZodType) =>
  optional(schema).catch(undefined as never)) as unknown as typeof optional);

export type AccountSettings = z.output<typeof AccountSettingsSchema>;
export type AccountSettingsPatch = z.output<typeof AccountSettingsPatchSchema>;
