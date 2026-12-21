import { describe, expect, test } from "bun:test";

import { isOsSecureStorageAvailable, protectSecret, unprotectSecret } from "./secureStore.js";

describe("secureStore", () => {
  test.skipIf(process.platform !== "win32")(
    "round-trips a secret through Windows DPAPI",
    async () => {
      const secret = `vyline-dpapi-${crypto.randomUUID()}`;

      const protectedValue = await protectSecret(secret);

      expect(protectedValue).not.toBe(secret);
      await expect(unprotectSecret(protectedValue)).resolves.toBe(secret);
    },
  );

  test("reports availability and refuses to protect without an OS keyring", async () => {
    // This VM has no Secret Service daemon / secret-tool, so the Linux path
    // is unavailable and protectSecret must fail loudly (never fall back
    // to plaintext here; the storage-key module owns the fallback).
    if (process.platform === "win32" || (await isOsSecureStorageAvailable())) {
      expect(await isOsSecureStorageAvailable()).toBe(true);
      return;
    }
    expect(await isOsSecureStorageAvailable()).toBe(false);
    await expect(protectSecret("no-keyring-secret")).rejects.toThrow(
      "OS secure storage is not available",
    );
    await expect(unprotectSecret("not-a-protected-value")).rejects.toThrow();
  });
});
