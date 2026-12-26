import { isLoopbackHost } from "./api/updater.js";

/**
 * Validate WebSocket Origin while allowing TLS-terminating reverse proxies.
 * The backend URL may be HTTP internally, but the public Host header remains
 * the browser's same-origin authority.
 */
export function isAllowedWebSocketOrigin(
  request: Request,
  allowedOrigins: ReadonlySet<string>,
): boolean {
  const origin = request.headers.get("origin");
  if (!origin || allowedOrigins.has(origin)) return true;

  let originUrl: URL;
  let requestUrl: URL;
  try {
    originUrl = new URL(origin);
    requestUrl = new URL(request.url);
  } catch {
    return false;
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") return false;
  if (originUrl.origin === requestUrl.origin) return true;

  const host = request.headers.get("host")?.trim().toLowerCase();
  return Boolean(host && originUrl.host.toLowerCase() === host);
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/**
 * ほかのサイトのページから、ブラウザー越しに届いた要求を断る。断る理由か null を返す。
 * ブラウザーは Host と、書き込みの Origin を必ず付けるので、無い要求は CLI などとして通す。
 */
export function rejectForeignRequest(
  request: Request,
  allowedOrigins: ReadonlySet<string>,
  checkHost: boolean,
): string | null {
  const host = request.headers.get("host");
  if (checkHost && host !== null && !isLoopbackHost(host)) {
    const hostname = hostnameOf(`http://${host}`);
    if (!hostname || ![...allowedOrigins].some((origin) => hostnameOf(origin) === hostname)) {
      return "host not allowed (add the URL you open to VYLINE_CORS_ORIGIN)";
    }
  }
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return null;
  // プロキシが Host を書き換えても、同じオリジンかはブラウザーが教えてくれる (ページからは偽れない)
  if (request.headers.get("sec-fetch-site") === "same-origin") return null;
  return isAllowedWebSocketOrigin(request, allowedOrigins)
    ? null
    : "origin not allowed (add it to VYLINE_CORS_ORIGIN)";
}
