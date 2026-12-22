/**
 * proxyConfig.ts — LINE 向け HTTP(S)/SOCKS プロキシ設定
 *
 * Bun は HTTP_PROXY / HTTPS_PROXY / ALL_PROXY を参照する。
 */

import { childLogger } from "./logger.js";

const log = childLogger("proxy");

type ProxyConfig = {
  enabled: boolean;
  url: string;
};

let current: ProxyConfig = {
  enabled: Boolean(process.env.HTTP_PROXY || process.env.HTTPS_PROXY || process.env.ALL_PROXY),
  url: process.env.ALL_PROXY || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || "",
};

export function getProxyConfig(): ProxyConfig {
  return { ...current };
}

const PROXY_SCHEMES = new Set(["http:", "https:", "socks5:"]);

/**
 * プロキシ URL として受け付けるのは、ホスト付きの http / https /
 * socks5 URL のみ。任意文字列を HTTP_PROXY 等に設定できると、悪意ある
 * プロキシへ後続の通信 (メディア取得、ステッカー、アップデータ等) を
 * 誘導できる。認証情報 (user:pass@host) はプロキシ認証の正規用途のため
 * 許可する。
 */
export function isValidProxyUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  return PROXY_SCHEMES.has(parsed.protocol) && parsed.hostname.length > 0;
}

export function setProxyConfig(next: ProxyConfig): ProxyConfig {
  const url = next.url.trim();
  const enabled = Boolean(next.enabled && url);
  if (enabled && !isValidProxyUrl(url)) {
    throw new Error("proxy URL must be an http, https, or socks5 URL with a host");
  }
  current = { enabled, url };
  if (current.enabled) {
    process.env.HTTP_PROXY = current.url;
    process.env.HTTPS_PROXY = current.url;
    process.env.ALL_PROXY = current.url;
    log.info({ url: current.url.replace(/:[^:@/]+@/, ":***@") }, "proxy enabled");
  } else {
    // biome-ignore lint/performance/noDelete: proxy variables must be absent when proxying is disabled.
    delete process.env.HTTP_PROXY;
    // biome-ignore lint/performance/noDelete: proxy variables must be absent when proxying is disabled.
    delete process.env.HTTPS_PROXY;
    // biome-ignore lint/performance/noDelete: proxy variables must be absent when proxying is disabled.
    delete process.env.ALL_PROXY;
    log.info("proxy disabled");
  }
  return getProxyConfig();
}
