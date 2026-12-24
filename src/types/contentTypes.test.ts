import { describe, expect, it } from "bun:test";
import { normalizeContentType } from "./contentTypes.js";

describe("normalizeContentType", () => {
  it("normalizes numeric LINE content types", () => {
    expect(normalizeContentType("1")).toBe("IMAGE");
    expect(normalizeContentType(16)).toBe("POSTNOTIFICATION");
    expect(normalizeContentType("22")).toBe("FLEX");
  });

  it("normalizes aliases and preserves unknown values", () => {
    expect(normalizeContentType("UNSEND")).toBe("UNSENT");
    expect(normalizeContentType("custom-type")).toBe("custom-type");
    expect(normalizeContentType(undefined)).toBe("NONE");
  });
});
