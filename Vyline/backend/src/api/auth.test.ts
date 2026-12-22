import { expect, test } from "bun:test";
import { Hono } from "hono";
import { authLoginRateLimit, resetAuthLoginRateLimits } from "./auth.js";

function testApp() {
  const app = new Hono();
  app.use(authLoginRateLimit);
  app.post("/api/auth/login/email", (c) => c.json({ ok: true }));
  app.post("/api/auth/login/qr", (c) => c.json({ ok: true }));
  app.get("/api/auth/accounts", (c) => c.json({ ok: true }));
  return app;
}

test("login attempts are rate-limited per client IP", async () => {
  resetAuthLoginRateLimits();
  const app = testApp();
  const ip = "203.0.113.7";
  for (let i = 0; i < 10; i++) {
    const res = await app.request("/api/auth/login/email", {
      method: "POST",
      headers: { "cf-connecting-ip": ip },
    });
    expect(res.status).toBe(200);
  }
  const limited = await app.request("/api/auth/login/email", {
    method: "POST",
    headers: { "cf-connecting-ip": ip },
  });
  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBeTruthy();
  // A different IP is unaffected.
  const other = await app.request("/api/auth/login/email", {
    method: "POST",
    headers: { "cf-connecting-ip": "203.0.113.8" },
  });
  expect(other.status).toBe(200);
});

test("non-login auth endpoints are not rate-limited", async () => {
  resetAuthLoginRateLimits();
  const app = testApp();
  for (let i = 0; i < 15; i++) {
    const res = await app.request("/api/auth/accounts", {
      headers: { "cf-connecting-ip": "203.0.113.9" },
    });
    expect(res.status).toBe(200);
  }
});
