import type { Env, MiddlewareHandler } from "hono";

/**
 * 画面から送る JSON 本文の型を RPC の型に載せる。型だけで、本文の検査はしない。
 * hono/validator は不正な JSON への応答が今と変わるので使わない。
 */
export const jsonBody =
  <T>(): MiddlewareHandler<Env, string, { in: { json: T } }> =>
  (_c, next) =>
    next();

/** `jsonBody` のクエリ版。値の検査はしない。 */
export const queryOf =
  <T>(): MiddlewareHandler<Env, string, { in: { query: T } }> =>
  (_c, next) =>
    next();
