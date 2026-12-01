import { describe, expect, test } from "bun:test";
import { TtlCache } from "./lineService/cache.js";
import {
  MAX_PREVIEW_DECRYPT_FAILURES,
  PREVIEW_DECRYPT_RETRY_DELAY_MS,
  recordPreviewDecryptFailure,
  shouldSkipPreviewDecrypt,
} from "./previewDecryptBackoff.js";

function newFailures(): TtlCache<true> {
  return new TtlCache<true>({
    ttlMs: PREVIEW_DECRYPT_RETRY_DELAY_MS,
    maxSize: MAX_PREVIEW_DECRYPT_FAILURES,
  });
}

describe("preview decrypt retry backoff", () => {
  test("suppresses repeated attempts only until the retry window expires", () => {
    const failed = newFailures();
    failed.set("chat:message", true, { at: 1_000 });

    expect(shouldSkipPreviewDecrypt(failed, "chat:message", 1_001)).toBe(true);
    expect(shouldSkipPreviewDecrypt(failed, "chat:message", 301_000)).toBe(false);
  });

  test("bounds retained failures and evicts the oldest entry", () => {
    const failed = newFailures();
    const base = Date.now();
    for (let index = 0; index < 501; index++) {
      failed.set(`chat:${index}`, true, { at: base + index });
    }

    expect(failed.size).toBe(500);
    expect(failed.has("chat:0")).toBe(false);
    expect(failed.has("chat:500")).toBe(true);
  });

  test("record helper stores a failure that suppresses retries", () => {
    const failed = newFailures();
    recordPreviewDecryptFailure(failed, "chat:message");
    expect(shouldSkipPreviewDecrypt(failed, "chat:message")).toBe(true);
  });
});
