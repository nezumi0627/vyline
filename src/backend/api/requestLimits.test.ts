import { describe, expect, test } from "bun:test";
import { resolveCorsOrigin } from "./corsPolicy.js";
import {
  bytesToBlob,
  isMalformedJsonError,
  MAX_ANDROID_BACKUP_CHUNK_BYTES,
  MAX_ANDROID_BACKUP_UPLOAD_BYTES,
  MAX_JSON_BODY_BYTES,
  MAX_PLUGIN_ZIP_BYTES,
  MAX_RAW_MEDIA_BYTES,
  readLimitedBytes,
  requestBodyLimitForPath,
  tooLargeContentLength,
} from "./requestLimits.js";

function context(headers: Record<string, string> = {}) {
  return { req: { header: (name: string) => headers[name.toLowerCase()] } } as never;
}

describe("API request safety helpers", () => {
  test("rejects malformed JSON errors without treating normal errors as JSON errors", () => {
    expect(isMalformedJsonError(new SyntaxError("Unexpected token"))).toBe(true);
    expect(isMalformedJsonError(new Error("database unavailable"))).toBe(false);
  });

  test("rejects oversized declared bodies before reading them", () => {
    expect(tooLargeContentLength(context({ "content-length": "101" }), 100)).toBe(true);
    expect(tooLargeContentLength(context({ "content-length": "100" }), 100)).toBe(false);
  });

  test("caps chunked bodies while keeping accepted payloads intact", async () => {
    const request = new Request("http://localhost/upload", {
      method: "POST",
      body: new Uint8Array([1, 2, 3]),
    });
    const accepted = await readLimitedBytes(
      { req: { raw: request, header: () => undefined } } as never,
      3,
    );
    expect(accepted).toEqual(new Uint8Array([1, 2, 3]));

    const rejected = await readLimitedBytes(
      {
        req: {
          raw: new Request("http://localhost/upload", {
            method: "POST",
            body: new Uint8Array([1, 2, 3, 4]),
          }),
          header: () => undefined,
        },
      } as never,
      3,
    );
    expect(rejected).toBeNull();
  });

  test("does not return a configured fallback for an unapproved CORS origin", () => {
    const allowed = new Set(["https://app.example"]);
    expect(resolveCorsOrigin("https://app.example", allowed, "https://fallback.example")).toBe(
      "https://app.example",
    );
    expect(resolveCorsOrigin("https://evil.example", allowed, "https://fallback.example")).toBe(
      undefined,
    );
    expect(resolveCorsOrigin(undefined, allowed, "https://fallback.example")).toBe(
      "https://fallback.example",
    );
  });

  test("converts bounded bytes to a typed Blob", async () => {
    const blob = bytesToBlob(new Uint8Array([65, 66]), "text/plain");
    // Bun 1.5 keeps the given type as-is (spec/Node behavior); Bun 1.4
    // used to append ";charset=utf-8" to text/* types.
    expect(blob.type).toBe("text/plain");
    expect(await blob.text()).toBe("AB");
  });
});

describe("requestBodyLimitForPath (S-02)", () => {
  test("caps ordinary JSON routes at 10MB by default", () => {
    expect(MAX_JSON_BODY_BYTES).toBe(10 * 1024 * 1024);
    expect(requestBodyLimitForPath("/api/auth/login/email", "POST")).toBe(MAX_JSON_BODY_BYTES);
    expect(requestBodyLimitForPath("/api/line/account-1/chats", "POST")).toBe(MAX_JSON_BODY_BYTES);
    expect(requestBodyLimitForPath("/v1/messages", "POST")).toBe(MAX_JSON_BODY_BYTES);
  });

  test("画面の設定の背景画像と、それが入る引き継ぎ ZIP は、大きい本文を受ける", () => {
    expect(requestBodyLimitForPath("/api/settings/accounts/u1/chat-image", "PUT")).toBe(15_000_000);
    expect(requestBodyLimitForPath("/api/handoff/u1/import", "POST")).toBe(23_000_000);
    expect(requestBodyLimitForPath("/api/settings/accounts/u1/preferences", "PATCH")).toBe(
      MAX_JSON_BODY_BYTES,
    );
  });

  test("keeps the existing send-media limits", () => {
    expect(requestBodyLimitForPath("/api/line/a/send-media", "POST")).toBe(15_000_000 + 1_000_000);
    expect(requestBodyLimitForPath("/api/line/a/send-media-batch", "POST")).toBe(
      60_000_000 + 2_000_000,
    );
  });

  test("gives raw-media uploads their 16MB class", () => {
    expect(requestBodyLimitForPath("/api/line/a/profile/image", "POST")).toBe(MAX_RAW_MEDIA_BYTES);
    expect(requestBodyLimitForPath("/api/line/a/profile/background", "POST")).toBe(
      MAX_RAW_MEDIA_BYTES,
    );
    expect(requestBodyLimitForPath("/api/line/a/chats/c1/picture", "POST")).toBe(
      MAX_RAW_MEDIA_BYTES,
    );
    expect(requestBodyLimitForPath("/api/line/a/albums/al1/media", "POST")).toBe(
      MAX_RAW_MEDIA_BYTES,
    );
    expect(requestBodyLimitForPath("/api/line/a/notes/media/video", "POST")).toBe(
      MAX_RAW_MEDIA_BYTES,
    );
    expect(requestBodyLimitForPath("/api/line/a/notes/comment-image", "POST")).toBe(
      MAX_RAW_MEDIA_BYTES,
    );
  });

  test("gives plugin installs 20MB and Android backups their own classes", () => {
    expect(requestBodyLimitForPath("/api/plugins/install", "POST")).toBe(MAX_PLUGIN_ZIP_BYTES);
    expect(requestBodyLimitForPath("/api/line/a/restore/android-backup", "POST")).toBe(
      MAX_ANDROID_BACKUP_UPLOAD_BYTES,
    );
    expect(
      requestBodyLimitForPath("/api/line/a/restore/android-backup/chunked/u1/chunks/0", "POST"),
    ).toBe(MAX_ANDROID_BACKUP_CHUNK_BYTES);
  });

  test("does not limit bodyless methods", () => {
    expect(requestBodyLimitForPath("/api/auth/accounts", "GET")).toBeNull();
    expect(requestBodyLimitForPath("/api/line/a/chats", "DELETE")).toBeNull();
    expect(requestBodyLimitForPath("/api/auth/login/email", "GET")).toBeNull();
  });
});
