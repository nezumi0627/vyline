/**
 * OBS メディア取得（プロトコルスタック downloadMessageData の置換）。
 * metadata.name に依存せず blob だけ返す。
 */

export type ObsDownloadDeps = {
  authToken: string;
  systemType: string;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  prefix?: string;
};

export function obsMessageDataUrl(
  messageId: string,
  isPreview = false,
  square = false,
  prefix = process.env.VYLINE_OBS_PREFIX ?? "https://obs-jp.line-apps.com/",
): string {
  // OBS は認証付きメディア置き場。環境変数での prefix 差し替えが
  // 平文 http に落ちないよう、https 以外は fail-closed で拒否する。
  if (!prefix.startsWith("https://")) {
    throw new Error("OBS prefix must use https (refusing plaintext media download)");
  }
  return `${prefix}r/${square ? "g2" : "talk"}/m/${encodeURIComponent(messageId)}${
    isPreview ? "/preview" : ""
  }`;
}

export async function downloadObsMessageResponse(
  deps: ObsDownloadDeps,
  messageId: string,
  opts: { preview?: boolean; square?: boolean; signal?: AbortSignal } = {},
): Promise<Response> {
  const preview = opts.preview ?? false;
  const square = opts.square ?? false;
  const url = obsMessageDataUrl(messageId, preview, square, deps.prefix);
  const res = await deps.fetch(url, {
    headers: {
      accept: "*/*",
      "x-line-application": deps.systemType,
      "x-Line-access": deps.authToken,
    },
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (!res.ok) throw new Error(`OBS download failed: HTTP ${res.status}`);
  if (!res.body) throw new Error("OBS download returned empty body");
  return res;
}

export async function downloadObsMessageBytes(
  deps: ObsDownloadDeps,
  messageId: string,
  opts: { preview?: boolean; square?: boolean; fallbackMime?: string } = {},
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const res = await downloadObsMessageResponse(deps, messageId, opts);
  const blob = await res.blob();
  if (!blob || blob.size === 0) {
    throw new Error("OBS download returned empty body");
  }
  const ab = await blob.arrayBuffer();
  return {
    bytes: new Uint8Array(ab),
    contentType: blob.type || opts.fallbackMime || "application/octet-stream",
  };
}
