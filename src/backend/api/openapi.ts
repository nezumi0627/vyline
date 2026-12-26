/**
 * api/openapi.ts — ルートの定義 (`createRoute`) に使う共通部分
 *
 * パス・クエリ・本文は zod で書く。型・入力の検査・OpenAPI の仕様は、そこから出る。
 * 応答は型と仕様のためだけに書き、実行時には検査しない。
 */
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { ApiError } from "@vyline/types";
import type { Context, MiddlewareHandler, TypedResponse } from "hono";
import type { ClientErrorStatusCode, ServerErrorStatusCode } from "hono/utils/http-status";
import type { JSONParsed } from "hono/utils/types";

export { createRoute, z };

// ─── ルーター ───────────────────────────────

/**
 * 値そのもの (トークンなど) は載せず、場所と理由だけを返す。
 * 日本語の理由は、そのまま画面に出せるように場所を付けない。
 */
const rejectInvalid = (
  result: { success: true } | { success: false; error: z.ZodError },
  c: Context,
) => {
  if (result.success) return;
  const { path, message } = result.error.issues[0]!;
  return fail(
    c,
    400,
    path.length && !/[ぁ-ん]/.test(message) ? `${path.join(".")}: ${message}` : message,
  );
};

/** Content-Type が無くても JSON として読む。空の本文は、省略できるルートでだけ受ける。 */
const readAsJson =
  (required: boolean): MiddlewareHandler =>
  async (c, next) => {
    const { headers } = c.req.raw;
    if (required || (await c.req.text())) headers.set("content-type", "application/json");
    else headers.delete("content-type");
    await next();
  };

/** `openapi()` でルートを定義するルーター。ルートの `middleware` は、本文を読む前に走る。 */
export function createRouter(): OpenAPIHono {
  const router = new OpenAPIHono({ defaultHook: rejectInvalid });
  const { openapi } = router;
  router.openapi = ((route, handler, hook) => {
    const body = route.request?.body;
    if (body && "application/json" in body.content)
      route = {
        ...route,
        middleware: [route.middleware ?? [], readAsJson(body.required ?? false)].flat(),
      };
    return openapi(route, handler, hook);
  }) as typeof openapi;
  return router;
}

// ─── 入力 ───────────────────────────────────

/** 空でない文字列。 */
export const required = (error = "required") => z.string({ error }).min(1, { error });

/** 省略できる値の型。exactOptionalPropertyTypes のまま渡せるように、値に `undefined` を含めない。 */
type Optional<T, I = T> = z.ZodExactOptional<z.ZodType<T, I | null | undefined>>;

/** 省略できる値。`null` も省略と同じに扱う。 */
export const optional = <T extends z.ZodType>(schema: T) =>
  schema
    .nullish()
    .transform((value) => value ?? undefined)
    .optional() as unknown as Optional<z.output<T>, z.input<T>>;

/** 空でない配列。 */
export const array = <T extends z.ZodType>(item: T) => z.array(item, "required").min(1, "required");

/** クエリの真偽値。`truthy` のほかの値と省略は `false`。 */
export const flag = (description?: string, truthy = ["1"]) =>
  z
    .string()
    .optional()
    .openapi({ enum: ["0", ...truthy], ...(description ? { description } : {}) })
    .transform((value) => truthy.includes(value ?? ""));

/** 省略できるクエリの文字列。 */
export const queryText = (description: string, max = Infinity) =>
  z
    .string()
    .refine((value) => value.length <= max, "too long")
    .optional()
    .openapi({ description }) as unknown as z.ZodExactOptional<z.ZodString>;

/** クエリの整数。 */
export const integer = (fallback: number, description?: string) =>
  z
    .string()
    .optional()
    .openapi({ type: "integer", default: fallback, ...(description ? { description } : {}) })
    .transform((value) => Number(value ?? fallback))
    .refine((value) => !Number.isNaN(value), "must be a number");

/** 省略できる選択肢。空文字も省略と同じに扱う。 */
export const oneOf = <const T extends string>(values: readonly T[]) =>
  z
    .union([z.enum(values as [T, ...T[]]), z.literal("")])
    .nullish()
    .openapi({ type: "string", enum: values as [T, ...T[]] })
    .transform((value) => value || undefined)
    .optional() as unknown as Optional<T, T | "">;

/**
 * 知らないキーを落とさない `z.object()`。型には、書いたキーだけが載る。
 * 省略と同じに扱う `null` などはキーごと落とす (残すと、後で重ねる既定値を消してしまう)。
 */
export const object = <T extends z.ZodRawShape>(shape: T) =>
  z
    .looseObject(shape)
    .overwrite(
      (value) =>
        Object.fromEntries(
          Object.entries(value).filter(([, item]) => item !== undefined),
        ) as typeof value,
    ) as unknown as z.ZodObject<T>;

export const jsonBody = <T extends z.ZodRawShape>(shape: T) => ({
  required: true,
  content: { "application/json": { schema: object(shape) } },
});

/** 本文ごと省略できる `jsonBody`。 */
export const optionalBody = <T extends z.ZodRawShape>(shape: T) => ({
  ...jsonBody(shape),
  required: false,
});

/** 画像などの、JSON でない本文。読み込みはルートの中でする。 */
export const rawBody = (mediaType: string, description?: string) => ({
  required: true,
  content: {
    [mediaType]: {
      schema: {
        type: "string" as const,
        format: "binary",
        ...(description ? { description } : {}),
      },
    },
  },
});

export const param = (description: string) => z.string().openapi({ description });
export const params = {
  accountId: param("Vyline アカウント ID（例: main）"),
  chatMid: param("チャット MID (u.../c.../r...)"),
  messageId: param("メッセージ ID"),
};
/** LINE アカウント (u + 16 進 32 桁) の MID。 */
export const AccountMid = z.object({
  mid: z
    .string()
    .regex(/^u[0-9a-f]{32}$/i, "invalid account MID")
    .openapi({ description: "LINE アカウントの MID (u...)" }),
});
export const Account = z.object({ accountId: params.accountId });
export const AccountChat = Account.extend({ chatMid: params.chatMid });

// ─── 応答 ───────────────────────────────────

/** 形を仕様に書かず、TypeScript の型だけを使う。配列は `z.array(typed<T>())` と書く。 */
export const typed = <T extends object>(
  ..._: [Extract<T, readonly unknown[]>] extends [never] ? [] : ["配列は z.array() で書く"]
) =>
  z
    .custom<T>((value) => typeof value === "object" && value !== null, "must be an object")
    .openapi({ type: "object" });

export const json = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { "application/json": { schema } },
});

/** `{ ok: true, ... }` の応答。 */
export const ok = <T extends z.ZodRawShape = {}>(description: string, shape?: T) =>
  json(description, z.object({ ok: z.literal(true), ...(shape as T) }));

/** `{ ok: true, ...T }` の応答。 */
export const okWith = <T extends object>(description: string) =>
  json(description, z.custom<{ ok: true } & T>().openapi({ type: "object" }));

/** 関数が返す値の型。 */
export type Result<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>;

export const binary = (description: string, mediaType = "*/*") => ({
  description,
  content: { [mediaType]: { schema: { type: "string" as const, format: "binary" } } },
});

const Failure = z.custom<ApiError>().openapi("Error", {
  type: "object",
  required: ["ok", "error"],
  properties: { ok: { type: "boolean", enum: [false] }, error: { type: "string" } },
});
export const failure = (description: string) => json(description, Failure);
export const errors = { "4XX": failure("失敗"), "5XX": failure("失敗") };

/** `undefined` の値は JSON に載らないので、省略できるキーにする。 */
type Sent<T> = {
  [K in keyof T as undefined extends T[K] ? (unknown extends T[K] ? K : never) : K]: T[K];
} & {
  [K in keyof T as undefined extends T[K] ? (unknown extends T[K] ? never : K) : never]?: Exclude<
    T[K],
    undefined
  >;
};

export const success = <T extends object = {}, S extends 200 | 201 | 202 = 200>(
  c: Context,
  data?: T,
  status = 200 as S,
) =>
  c.json({ ok: true, ...data }, status) as Response &
    TypedResponse<JSONParsed<{ ok: true } & Sent<T>>, S, "json">;

/** 失敗の応答の本文は、どれも `ApiError` にそろえる。 */
export type ErrorResponse = Response &
  (
    | TypedResponse<ApiError, ClientErrorStatusCode, "json">
    | TypedResponse<ApiError, ServerErrorStatusCode, "json">
  );

export const fail = (
  c: Context,
  status: ClientErrorStatusCode | ServerErrorStatusCode,
  message: string,
  details?: object,
) => c.json({ ok: false, error: message, ...details }, status) as ErrorResponse;
