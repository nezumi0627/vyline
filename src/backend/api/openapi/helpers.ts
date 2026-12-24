/**
 * api/openapi.line.ts — BFF (/api/line) 内部 API の OpenAPI 3.1 仕様
 *
 * 通話 WebSocket だけは例外で、Hono の外で素の /line/{accountId}/call/ws を受ける。
 *
 * Swagger UI は GET /docs および /swagger で提供される。
 * 公開 REST API (/v1) の仕様は openapi.yaml を参照（/openapi/v1.yaml で提供）。
 *
 * operationId は可能な限り LINE プロトコルの関数名（RPC_DICTIONARY の
 * canonicalName、linejs 相当）を尊重する。LINE に対応 RPC が無いものは
 * Vyline 拡張として camelCase で定義する。
 */

// ── 共通フラグメント ────────────────────────────────────────

export const acc = {
  name: "accountId",
  in: "path",
  required: true,
  schema: { type: "string" },
  description: "Vyline アカウント ID（例: main）",
} as const;

export const chatMid = {
  name: "chatMid",
  in: "path",
  required: true,
  schema: { type: "string" },
  description: "チャット MID (u.../c.../r...)",
} as const;

export const pathParam = (name: string, description: string) =>
  ({
    name,
    in: "path",
    required: true,
    schema: { type: "string" },
    description,
  }) as const;

export const queryParam = (name: string, description: string, required = false) =>
  ({
    name,
    in: "query",
    required,
    schema: { type: "string" },
    description,
  }) as const;

export const ok = {
  type: "object",
  properties: { ok: { type: "boolean" } },
} as const;

export const error = {
  type: "object",
  properties: { ok: { type: "boolean", enum: [false] }, error: { type: "string" } },
} as const;

export const jsonRes = (description: string) => ({
  description,
  content: { "application/json": { schema: { type: "object" } } },
});

export const okRes = () => ({
  description: "結果",
  content: { "application/json": { schema: ok } },
});

export const body = (
  required: string[],
  properties: Record<string, unknown>,
  description?: string,
) => ({
  required: true,
  description,
  content: {
    "application/json": {
      schema: { type: "object", required, properties },
    },
  },
});

export const binaryBody = (description: string, contentType = "application/octet-stream") => ({
  required: true,
  description,
  content: {
    [contentType]: { schema: { type: "string", format: "binary" } },
  },
});

// ── 操作テーブル ────────────────────────────────────────────
// [routePath, method, tag, spec]
// operationId は LINE 関数名準拠（Vyline 拡張は description に明記）

export type Method = "get" | "post" | "put" | "patch" | "delete";
export interface OpSpec {
  /** operationId — LINE 関数名（canonicalName）準拠 */
  op: string;
  summary: string;
  description?: string;
  tags: string[];
  params?: readonly object[];
  requestBody?: Record<string, unknown>;
  responses?: Record<string, unknown>;
}
