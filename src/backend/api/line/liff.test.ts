import { expect, test } from "bun:test";
import { lineOpenApiSpec } from "../openapi.line.js";
import { liffRouter } from "./liff.js";

for (const action of ["close", "remove"]) {
  test(`アンケートの ${action} は POST だけで受ける`, async () => {
    const path = `/no-such-account/poll/q1/${action}/c1`;
    // ログインしていないアカウントなので、LINE には送らずに 401 が返る。
    expect((await liffRouter.request(path, { method: "POST" })).status).toBe(401);
    expect((await liffRouter.request(path)).status).toBe(404);

    const spec = lineOpenApiSpec.paths as Record<string, object>;
    expect(
      Object.keys(spec[`/api/line/{accountId}/poll/{questionId}/${action}/{chatMid}`] ?? {}),
    ).toEqual(["post"]);
  });
}
