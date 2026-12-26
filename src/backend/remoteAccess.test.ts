import { expect, test } from "bun:test";
import { isAllowedWebSocketOrigin, rejectForeignRequest } from "./remoteAccess.js";

test("allows same-origin WebSocket requests behind a TLS reverse proxy", () => {
  const request = new Request("http://127.0.0.1:3001/line/main/call/ws", {
    headers: {
      host: "vyline.example",
      origin: "https://vyline.example",
    },
  });

  expect(isAllowedWebSocketOrigin(request, new Set(["http://localhost:5173"]))).toBe(true);
});

test("rejects cross-site WebSocket origins", () => {
  const request = new Request("http://127.0.0.1:3001/line/main/call/ws", {
    headers: {
      host: "vyline.example",
      origin: "https://attacker.example",
    },
  });

  expect(isAllowedWebSocketOrigin(request, new Set(["http://localhost:5173"]))).toBe(false);
});

const ALLOWED = new Set(["http://localhost:5173", "https://pc.tailnet.ts.net"]);
const check = (method: string, host: string, origin?: string, checkHost = true) =>
  rejectForeignRequest(
    new Request("http://127.0.0.1:3001/", {
      method,
      headers: { host, ...(origin === undefined ? {} : { origin }) },
    }),
    ALLOWED,
    checkHost,
  );

test.each(["localhost:3001", "127.0.0.1:3001", "127.1.2.3", "[::1]:3001", "pc.tailnet.ts.net"])(
  "accepts the host %s",
  (host) => {
    expect(check("GET", host)).toBeNull();
  },
);

test.each(["other.example:3001", "localhost.other.example", "192.168.0.10:3001", ""])(
  "rejects the host %p even when the origin matches it",
  (host) => {
    expect(check("GET", host)).toContain("host not allowed");
    expect(check("POST", host, `http://${host}`)).toContain("host not allowed");
  },
);

test.each([
  ["no origin", "localhost:3001", undefined],
  ["the same origin", "localhost:3001", "http://localhost:3001"],
  ["an allowed origin", "localhost:3001", "http://localhost:5173"],
  ["an allowed proxy", "pc.tailnet.ts.net", "https://pc.tailnet.ts.net"],
])("accepts a write with %s", (_name, host, origin) => {
  expect(check("POST", host, origin)).toBeNull();
});

test.each(["https://other.example", "http://localhost:9999", "null"])(
  "rejects a write from the origin %s",
  (origin) => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(check(method, "localhost:3001", origin)).toContain("origin not allowed");
    }
    // 読み取りの応答は CORS が守る
    expect(check("GET", "localhost:3001", origin)).toBeNull();
  },
);

test("a request without a host is not from a browser", () => {
  const request = new Request("http://127.0.0.1:3001/", { method: "POST" });
  expect(rejectForeignRequest(request, ALLOWED, true)).toBeNull();
});

test("without the host check, a write still needs a matching origin", () => {
  expect(check("POST", "nas.local:3000", "http://nas.local:3000", false)).toBeNull();
  expect(check("POST", "nas.local:3000", "https://other.example", false)).toContain("origin");
});

test.each([
  ["same-origin", true],
  ["same-site", false],
  ["cross-site", false],
])("a proxy that rewrites the host passes %s writes: %p", (site, allowed) => {
  const headers = {
    host: "127.0.0.1:3001",
    origin: "https://vyline.example",
    "sec-fetch-site": site,
  };
  const request = new Request("http://127.0.0.1:3001/", { method: "POST", headers });
  expect(rejectForeignRequest(request, ALLOWED, true) === null).toBe(allowed);
});
