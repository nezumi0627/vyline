import { isIP } from "node:net";

/**
 * /api を backend へ中継する。backend は /api 付きの BFF ルートを正本として公開するため、
 * prefix は削らない (削ると設定・引継ぎ・診断 API が 404 になる)。
 */
export async function proxyApi(req: Request, backend: string): Promise<Response> {
  const { hostname, pathname, search } = new URL(req.url);
  // Bun の開発サーバーが Host を確かめるのは画面のファイルだけなので、同じ条件をここでも見る
  if (!/(^|\.)localhost$/.test(hostname) && !isIP(hostname.replace(/^\[|\]$/g, "")))
    return new Response("host not allowed", { status: 403 });
  try {
    return await fetch(new URL(pathname + search, backend), {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal: req.signal,
      redirect: "manual",
      decompress: false,
      // events/stream (SSE) は開いたままにするので、時間では切らない
      timeout: false,
    } as BunFetchRequestInit);
  } catch (error) {
    if (!req.signal.aborted) console.error(`${req.method} ${pathname}: ${error}`);
    return new Response("backend unavailable", { status: 502 });
  }
}
