/**
 * service/preferencesSchema.ts — 画面の設定のうち、サーバーに保存する項目の形
 *
 * ここに無い項目 (文字の大きさ・サイドバーの幅・Web 通知・配信者モードなど) は端末ごとの設定で、
 * ブラウザに残る。背景画像は大きいので、`chatImage` として別に読み書きする。
 */
import { object, optional, z } from "../schema.js";

const text = z.string().max(128);
const id = z.string().max(128);

const items = {
  theme: z.object({
    id: text,
    name: text,
    accent: text,
    accentContrast: text,
    bg: text,
    surface: text,
    surface2: text,
    sidebar: text,
    text,
    textDim: text,
    border: text,
    msgIn: text,
    msgOut: text,
    msgInText: text,
    msgOutText: text,
    radius: z.number().min(0).max(64),
    chatBg: text,
    pattern: z.union([z.literal(0), z.literal(1)]),
  }),
  uiLanguage: z.enum([
    "system",
    "ja",
    "en",
    "zh-TW",
    "zh-CN",
    "id",
    "ko",
    "es",
    "fr",
    "de",
    "pt-BR",
    "vi",
    "th",
  ]),
  readReceipts: z.boolean().openapi({ description: "トークを開いたときに既読を送る" }),
  plainSendAutoFallback: z
    .boolean()
    .openapi({ description: "暗号化できない相手に、確認なしで平文送信に切り替える" }),
  showReaderList: z.boolean(),
  animationMode: z.enum(["vyline", "feather", "none"]),
  chatSort: z.enum(["recent", "unread", "custom"]),
  bubbleTail: z.boolean(),
  showStatusMessage: z.boolean(),
  showBackground: z.boolean(),
  highQualityImages: z.boolean(),
  mediaAutoSave: z.boolean(),
  linkPreviewLimit: z.int().min(0).max(10),
  notificationsEnabled: z.boolean(),
  customOrder: z.array(id).max(20_000).openapi({ description: "トークの並び順 (MID)" }),
  stickerFavorites: z
    .array(
      z.object({
        type: z.enum(["sticker", "emoji"]),
        packageId: id,
        id,
        url: z.string().max(4096),
        name: optional(z.string().max(1000)),
      }),
    )
    .max(20_000),
};
const chat = {
  pinned: z.boolean(),
  muted: z.boolean(),
  hidden: z.boolean(),
  readDisabled: z.boolean().openapi({ description: "このトークには既読を送らない" }),
  localName: z.string().max(1000).openapi({ description: "空文字は、付けた名前を消す" }),
};

const build = (item: typeof optional) => {
  const partial = <T extends Record<string, z.ZodType>>(shape: T) =>
    Object.fromEntries(
      Object.entries(shape).map(([key, value]) => [key, item(value)]),
    ) as unknown as { [K in keyof T]: ReturnType<typeof optional<T[K]>> };
  return object({
    ...partial(items),
    chats: item(z.record(id, object(partial(chat)))).openapi({
      description: "トークごとの設定 (キーは MID)",
    }),
  });
};

/** 保存するときの本文と、読むときの応答。書いた項目だけがある。 */
export const PreferencesSchema = build(optional).openapi("Preferences");

/** 保存済みの値やファイルの中身。形に合わない項目だけを、無かったことにする。 */
export const StoredPreferencesSchema = build(((schema: z.ZodType) =>
  optional(schema).catch(undefined as never)) as unknown as typeof optional);

export const ChatImage = z
  .string()
  .max(14_000_000)
  .openapi({ description: "背景画像の URL か data URL。空文字は画像なし" });

export const PREFERENCE_KEYS = Object.keys(items) as Array<keyof typeof items>;
export const CHAT_PREFERENCE_KEYS = Object.keys(chat) as Array<keyof typeof chat>;

export type Preferences = z.output<typeof PreferencesSchema>;
export type ChatPreferences = NonNullable<Preferences["chats"]>[string];
