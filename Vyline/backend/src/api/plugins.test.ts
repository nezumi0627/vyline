import { describe, expect, test } from "bun:test";
import { pluginsApi } from "./plugins.js";

function streamingBody(totalBytes: number, chunkBytes = 1024 * 1024): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunkBytes, totalBytes - sent);
      controller.enqueue(new Uint8Array(size));
      sent += size;
    },
  });
}

describe("plugin install body limit (S-02)", () => {
  test("rejects a 21MB streamed zip without content-length before buffering it", async () => {
    const response = await pluginsApi.request(
      new Request("http://localhost/install", {
        method: "POST",
        headers: { "x-vyline-local-request": "1" },
        body: streamingBody(21 * 1024 * 1024),
        // DOM lib の RequestInit には duplex が無いが、ストリームボディには必須。
        duplex: "half",
      } as RequestInit),
    );
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "plugin zip is too large (max 20MB)" });
  });

  test("small garbage reaches zip validation instead of the size limit", async () => {
    const response = await pluginsApi.request("/install", {
      method: "POST",
      headers: { "x-vyline-local-request": "1" },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(response.status).toBe(400);
  });
});
