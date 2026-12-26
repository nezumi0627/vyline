/**
 * api/cdn.ts — LINE CDN（スタンプ / sticon）プロキシ + ディスクキャッシュ
 *
 * GET /cdn/line?u=<encoded https url>
 */

import {
  CdnNotFoundError,
  getCachedLineCdn,
  isAllowedLineCdnUrl,
} from "../storage/cdnAssetCache.js";
import { childLogger } from "../logger.js";
import { binary, createRoute, createRouter, errors, fail, object, queryText } from "./openapi.js";

const log = childLogger("bff:cdn");

// 1x1 透明 PNG（404 フォールバック。壊れた画像アイコンを出さない）
const TRANSPARENT_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

const url = queryText("LINE の CDN の https の URL。`u` と `url` のどちらでもよい");

export const cdnRouter = createRouter().openapi(
  createRoute({
    method: "get",
    path: "/line",
    operationId: "getLineCdnAsset",
    summary: "LINE の CDN の画像を取得",
    description: "見つからない画像は、1x1 の透明な PNG を返す。",
    tags: ["cdn"],
    request: { query: object({ u: url, url }) },
    responses: { 200: binary("画像", "image/*"), ...errors },
  }),
  async (c) => {
    const query = c.req.valid("query");
    const raw = query.u ?? query.url ?? "";
    let url: string;
    try {
      url = decodeURIComponent(raw);
    } catch {
      return fail(c, 400, "bad url");
    }
    if (!url || !isAllowedLineCdnUrl(url)) {
      return fail(c, 400, "url not allowed");
    }

    try {
      const { buf, contentType, fromCache } = await getCachedLineCdn(url);
      const body = Buffer.from(buf);
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Cache-Control": "public, max-age=604800, immutable",
          "X-Vyline-Cdn-Cache": fromCache ? "HIT" : "MISS",
        },
      });
    } catch (err) {
      log.debug({ err, url }, "cdn proxy failed");
      // 404 は透過 PNG を返してフォールバック（画像エラーを出さない）
      if (err instanceof CdnNotFoundError) {
        return new Response(Buffer.from(TRANSPARENT_PNG), {
          status: 200,
          headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=604800, immutable",
            "X-Vyline-Cdn-Cache": "MISS-404",
          },
        });
      }
      return fail(c, 502, "upstream service unavailable");
    }
  },
);
