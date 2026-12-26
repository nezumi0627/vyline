/**
 * schema.ts — ルートの入力と保存データの両方に使う zod の部品
 */
import { z } from "@hono/zod-openapi";

export { z };

/** 省略できる値の型。exactOptionalPropertyTypes のまま渡せるように、値に `undefined` を含めない。 */
export type Optional<T, I = T> = z.ZodExactOptional<z.ZodType<T, I | null | undefined>>;

/** 省略できる値。`null` も省略と同じに扱う。 */
export const optional = <T extends z.ZodType>(schema: T) =>
  schema
    .nullish()
    .transform((value) => value ?? undefined)
    .optional() as unknown as Optional<z.output<T>, z.input<T>>;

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
