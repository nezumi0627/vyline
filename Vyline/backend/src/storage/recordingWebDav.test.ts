import { describe, expect, test } from "bun:test";
import { validateWebDavUrl } from "./recordingWebDav.js";

describe("validateWebDavUrl address screening", () => {
  test("rejects the 3fff::/20 documentation range as not public (T3-09, RFC 9637)", async () => {
    await expect(validateWebDavUrl({ path: "https://[3fff::1]/dav" })).rejects.toThrow(
      "許可されていません",
    );
    await expect(validateWebDavUrl({ path: "https://[3fff:ffff::1]/dav" })).rejects.toThrow(
      "許可されていません",
    );
  });

  test("still accepts genuine global unicast IPv6 and rejects other reserved ranges", async () => {
    const ok = await validateWebDavUrl({ path: "https://[2606:4700:4700::1111]/dav" });
    expect(ok.host).toBe("2606:4700:4700::1111");
    await expect(validateWebDavUrl({ path: "https://[2001:db8::1]/dav" })).rejects.toThrow(
      "許可されていません",
    );
    await expect(validateWebDavUrl({ path: "https://[2001::1]/dav" })).rejects.toThrow(
      "許可されていません",
    );
    await expect(validateWebDavUrl({ path: "https://[::1]/dav" })).rejects.toThrow(
      "許可されていません",
    );
  });

  test("treats unique-local IPv6 as private: rejected unless explicitly allowed", async () => {
    await expect(validateWebDavUrl({ path: "https://[fc00::1]/dav" })).rejects.toThrow(
      "許可されていません",
    );
    const ok = await validateWebDavUrl({
      path: "https://[fc00::1]/dav",
      allowPrivateNetwork: true,
    });
    expect(ok.host).toBe("fc00::1");
  });
});
