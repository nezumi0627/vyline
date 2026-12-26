import type { Context } from "hono";

/** Encoded media limit. The decoded payload is smaller than this value. */
export const MAX_MEDIA_BASE64_CHARS = Number(
  process.env.VYLINE_MAX_MEDIA_BASE64_CHARS ?? 15_000_000,
);
export const MAX_MEDIA_BATCH_ITEMS = Number(process.env.VYLINE_MAX_MEDIA_BATCH_ITEMS ?? 32);
export const MAX_MEDIA_BATCH_BASE64_CHARS = Number(
  process.env.VYLINE_MAX_MEDIA_BATCH_BASE64_CHARS ?? 60_000_000,
);
export const MAX_RAW_MEDIA_BYTES = Number(
  process.env.VYLINE_MAX_RAW_MEDIA_BYTES ?? 16 * 1024 * 1024,
);

/**
 * S-02: JSON 系ボディの既定上限。従来は Bun の 2GB キャップのみで、
 * 数百MB〜2GB のバッファリングが可能だった。10MB は全 JSON エンド
 * ポイントの正規用途を十分に上回る (送信メディア等は別クラス)。
 */
export const MAX_JSON_BODY_BYTES = Number(
  process.env.VYLINE_MAX_JSON_BODY_BYTES ?? 10 * 1024 * 1024,
);

/** 設定の背景画像 (data URL) と、それを含む引き継ぎ ZIP (base64)。 */
const MAX_CHAT_IMAGE_BODY_BYTES = 15_000_000;
const MAX_HANDOFF_BODY_BYTES = 23_000_000;

/** Android バックアップの非分割アップロード上限 (数百MBの正規用途のため 2GB 既定)。 */
export const MAX_ANDROID_BACKUP_UPLOAD_BYTES = Number(
  process.env.VYLINE_ANDROID_BACKUP_MAX_BYTES ?? 2 * 1024 * 1024 * 1024,
);

/**
 * Android バックアップ分割アップロードの 1 chunk 上限の天井。
 * androidBackupService は env (既定 512KB) をこの値以下にクランプする。
 */
export const MAX_ANDROID_BACKUP_CHUNK_BYTES = 768 * 1024;

/**
 * プラグイン ZIP の上限。pluginPlatform.MAX_ZIP_BYTES と同じ値に保つこと
 * (インストーラー側が権威ある上限で、こちらはミドルウェアの事前判定用)。
 */
export const MAX_PLUGIN_ZIP_BYTES = 20 * 1024 * 1024;

/**
 * S-02: パス・メソッド別のリクエストボディ上限 (content-length による
 * 事前判定用)。null は「このミドルウェアでは制限しない」
 * (ボディを読まないメソッド、またはハンドラー側でストリーミング制限
 * 済みの経路は各ハンドラーの上限が権威)。
 *
 * 注意: content-length の申告がない (chunked 等) リクエストはこの事前
 * 判定を素通りする。JSON 系は c.req.json() のバッファリングが残るため、
 * 完全な防御ではなく、Bun の maxRequestBodySize が最終的な天井になる。
 * 宣言ありの巨大ボディをバッファ前に 413 で弾くことが目的。
 */
export function requestBodyLimitForPath(path: string, method: string): number | null {
  if (method !== "POST" && method !== "PUT" && method !== "PATCH") return null;
  const local = path.replace(/^\/api/, "");
  if (local.endsWith("/send-media")) return MAX_MEDIA_BASE64_CHARS + 1_000_000;
  if (local.endsWith("/send-media-batch")) return MAX_MEDIA_BATCH_BASE64_CHARS + 2_000_000;
  if (/^\/line\/[^/]+\/restore\/android-backup$/.test(local)) {
    return MAX_ANDROID_BACKUP_UPLOAD_BYTES;
  }
  if (/^\/line\/[^/]+\/restore\/android-backup\/chunked\/[^/]+\/chunks\/\d+$/.test(local)) {
    return MAX_ANDROID_BACKUP_CHUNK_BYTES;
  }
  if (/^\/settings\/accounts\/[^/]+\/chat-image$/.test(local)) return MAX_CHAT_IMAGE_BODY_BYTES;
  if (/^\/handoff\/[^/]+\/(?:inspect|import)$/.test(local)) return MAX_HANDOFF_BODY_BYTES;
  if (local === "/plugins/install") return MAX_PLUGIN_ZIP_BYTES;
  if (
    /^\/line\/[^/]+\/(?:profile\/(?:image|background)|chats\/[^/]+\/picture|albums\/[^/]+\/media|notes\/media\/(?:image|video)|notes\/comment-image)$/.test(
      local,
    )
  ) {
    return MAX_RAW_MEDIA_BYTES;
  }
  return MAX_JSON_BODY_BYTES;
}

function contentLength(c: Context): number | null {
  const raw = c.req.header("content-length");
  if (raw === undefined) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function tooLargeContentLength(c: Context, limit: number): boolean {
  const length = contentLength(c);
  return length !== null && length > limit;
}

/** Read a request body without ever retaining more than limit + 1 bytes. */
export async function readLimitedBytes(
  c: Context,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (tooLargeContentLength(c, limit)) return null;
  const stream = c.req.raw.body;
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel("request body too large");
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export function bytesToBlob(bytes: Uint8Array, type?: string): Blob {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return new Blob([copy], type ? { type } : undefined);
}

export function isMalformedJsonError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "SyntaxError") return true;
  const message = error.message.toLowerCase();
  return (
    message.includes("malformed json") ||
    message.includes("invalid json") ||
    message.includes("unexpected end of json")
  );
}
