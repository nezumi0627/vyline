import { afterEach, describe, expect, test } from "bun:test";
import { getProxyConfig, isValidProxyUrl, setProxyConfig } from "./proxyConfig.js";

const previousEnv = {
  HTTP_PROXY: process.env.HTTP_PROXY,
  HTTPS_PROXY: process.env.HTTPS_PROXY,
  ALL_PROXY: process.env.ALL_PROXY,
};

afterEach(() => {
  setProxyConfig({ enabled: false, url: "" });
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) {
      delete process.env[key as keyof typeof previousEnv];
    } else {
      process.env[key as keyof typeof previousEnv] = value;
    }
  }
});

describe("isValidProxyUrl", () => {
  test("accepts http, https, and socks5 URLs with a host", () => {
    for (const url of [
      "http://proxy.example:8080",
      "https://proxy.example",
      "socks5://127.0.0.1:1080",
      "http://user:pass@proxy.example:8080",
      "  https://proxy.example  ",
    ]) {
      expect(isValidProxyUrl(url)).toBe(true);
    }
  });

  test("rejects anything that is not a host-bearing http/https/socks5 URL", () => {
    for (const url of [
      "",
      "   ",
      "not a url",
      "proxy.example:8080",
      "ftp://proxy.example",
      "file:///etc/passwd",
      "http://",
      "javascript:alert(1)",
      "socks://proxy.example:1080",
    ]) {
      expect(isValidProxyUrl(url)).toBe(false);
    }
  });
});

describe("setProxyConfig", () => {
  test("applies a valid proxy URL to the process environment", () => {
    const proxy = setProxyConfig({ enabled: true, url: "http://proxy.example:8080" });
    expect(proxy).toEqual({ enabled: true, url: "http://proxy.example:8080" });
    expect(process.env.HTTP_PROXY).toBe("http://proxy.example:8080");
    expect(process.env.HTTPS_PROXY).toBe("http://proxy.example:8080");
    expect(process.env.ALL_PROXY).toBe("http://proxy.example:8080");
  });

  test("rejects an invalid URL without changing the active config", () => {
    setProxyConfig({ enabled: true, url: "https://proxy.example:3128" });
    expect(() => setProxyConfig({ enabled: true, url: "ftp://evil.example" })).toThrow(
      "proxy URL must be an http, https, or socks5 URL with a host",
    );
    expect(getProxyConfig()).toEqual({ enabled: true, url: "https://proxy.example:3128" });
    expect(process.env.HTTP_PROXY).toBe("https://proxy.example:3128");
  });

  test("disabling the proxy clears the environment variables", () => {
    setProxyConfig({ enabled: true, url: "http://proxy.example:8080" });
    const proxy = setProxyConfig({ enabled: false, url: "" });
    expect(proxy).toEqual({ enabled: false, url: "" });
    expect(process.env.HTTP_PROXY).toBeUndefined();
    expect(process.env.HTTPS_PROXY).toBeUndefined();
    expect(process.env.ALL_PROXY).toBeUndefined();
  });
});
