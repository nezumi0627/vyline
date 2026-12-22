/**
 * e2e/support/redirectLine.ts — バックエンドに --preload する。
 *
 * バックエンドのコードはそのままで、LINE の RPC 宛ての fetch だけを
 * 偽 LINE サーバーへ向ける。それ以外の外部への fetch は通さない。
 */

const fake = process.env.E2E_FAKE_LINE_URL;
if (!fake) throw new Error("E2E_FAKE_LINE_URL is required");

const realFetch = globalThis.fetch;

globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname === "127.0.0.1") return realFetch(request);
    if (request.headers.get("content-type") !== "application/x-thrift") {
      throw new Error(`E2E: external request blocked: ${url.hostname}`);
    }
    return realFetch(new URL(url.pathname, fake), {
      method: "POST",
      headers: { "content-type": "application/x-thrift" },
      body: await request.arrayBuffer(),
      signal: request.signal,
    });
  },
  { preconnect: realFetch.preconnect },
);
