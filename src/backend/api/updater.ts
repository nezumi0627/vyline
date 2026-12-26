import { createRoute, createRouter, errors, fail, jsonBody, ok, success, z } from "./openapi.js";
import type { MiddlewareHandler } from "hono";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const OWNER = "nezumi0627";
const REPO = "Vyline";
const RELEASES_API = `https://api.github.com/repos/${OWNER}/${REPO}/releases`;
const MAX_INSTALLER_BYTES = 150 * 1024 * 1024;
const VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function isValidVersion(value: string): boolean {
  const match = VERSION.exec(value);
  return Boolean(
    match &&
    !match[4]
      ?.split(".")
      .some((part) => /^\d+$/.test(part) && part.length > 1 && part.startsWith("0")),
  );
}

export function releaseMatchesChannel(prerelease: boolean, channel: "stable" | "beta"): boolean {
  return channel === "beta" ? prerelease : !prerelease;
}

export function isLoopbackHost(value: string): boolean {
  let hostname: string;
  try {
    hostname = (value.includes("://") ? new URL(value) : new URL(`http://${value}`)).hostname
      .replace(/^\[|\]$/g, "")
      .toLowerCase();
  } catch {
    return false;
  }
  return (
    hostname === "localhost" ||
    hostname === "::1" ||
    (isIP(hostname) === 4 && hostname.split(".")[0] === "127")
  );
}

export function isAllowedLoopbackRequest(origin: string | undefined, host: string): boolean {
  if (!origin || !isLoopbackHost(origin) || !isLoopbackHost(host)) return false;
  try {
    const parsed = new URL(origin);
    return /^https?:$/.test(parsed.protocol) && parsed.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

export function isLocalInstallerRuntime(
  nodeEnv: string | undefined,
  host: string | undefined,
  lanAccess: string | undefined,
): boolean {
  const bindHost = lanAccess === "true" ? "" : (host ?? "127.0.0.1");
  return nodeEnv === "production" && Boolean(bindHost && isLoopbackHost(bindHost));
}

/** Setup.exe で入れた版か。portable 版にはアンインストーラーが無い。 */
export function isInstalledCopy(executableDirectory: string): boolean {
  return existsSync(join(executableDirectory, "unins000.exe"));
}

const requireLocalInstaller: MiddlewareHandler = async (c, next) => {
  if (
    !isLocalInstallerRuntime(
      process.env.NODE_ENV,
      process.env.VYLINE_HOST,
      process.env.VYLINE_LAN_ACCESS,
    )
  )
    return fail(c, 403, "local installer launch is disabled");
  if (!isAllowedLoopbackRequest(c.req.header("origin"), c.req.header("host") ?? ""))
    return fail(c, 403, "loopback browser request required");
  if (process.platform !== "win32")
    return fail(c, 501, "installer launch is supported on Windows only");
  if (!isInstalledCopy(dirname(process.execPath)))
    return fail(c, 409, "portable copies are updated by hand");
  return next();
};

export const updaterRouter = createRouter()
  .openapi(
    createRoute({
      method: "get",
      path: "/capability",
      operationId: "getUpdaterCapability",
      summary: "画面から更新できるか確かめる",
      tags: ["updater"],
      responses: { 200: ok("更新できるか", { canLaunchInstaller: z.boolean() }), ...errors },
    }),
    (c) =>
      success(c, {
        canLaunchInstaller:
          process.platform === "win32" &&
          isInstalledCopy(dirname(process.execPath)) &&
          isLocalInstallerRuntime(
            process.env.NODE_ENV,
            process.env.VYLINE_HOST,
            process.env.VYLINE_LAN_ACCESS,
          ),
      }),
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/launch",
      operationId: "launchInstaller",
      summary: "更新用のインストーラーを取得して起動",
      description: "Setup.exe で入れた Windows 版だけで使える。",
      tags: ["updater"],
      request: {
        body: jsonBody({
          version: z.string().refine(isValidVersion, "invalid release version"),
          channel: z.enum(["stable", "beta"]),
        }),
      },
      middleware: requireLocalInstaller,
      responses: { 202: ok("起動した", { launched: z.boolean() }), ...errors },
    }),
    async (c) => {
      const body = c.req.valid("json");

      try {
        const releaseResponse = await fetch(
          `${RELEASES_API}/tags/${encodeURIComponent(`v${body.version}`)}`,
          {
            headers: { Accept: "application/vnd.github+json" },
            signal: AbortSignal.timeout(12_000),
          },
        );
        if (!releaseResponse.ok) throw new Error("GitHub release lookup failed");
        const release = (await releaseResponse.json()) as {
          tag_name?: string;
          prerelease?: boolean;
          draft?: boolean;
          assets?: Array<{
            name?: string;
            browser_download_url?: string;
            digest?: string;
            size?: number;
          }>;
        };
        const tag = release.tag_name?.replace(/^v/i, "");
        const tagIsPrerelease = tag ? VERSION.exec(tag)?.[4] !== undefined : false;
        const releaseIsPrerelease = release.prerelease === true;
        if (
          tag !== body.version ||
          release.draft === true ||
          tagIsPrerelease !== releaseIsPrerelease ||
          !releaseMatchesChannel(releaseIsPrerelease, body.channel)
        )
          return fail(c, 409, "release channel changed; check again");
        const assetName = `VylineSetup-${tag}.exe`;
        const asset = release.assets?.find((item) => item.name === assetName);
        const expectedDigest = asset?.digest?.match(/^sha256:([\da-f]{64})$/i)?.[1]?.toLowerCase();
        const downloadUrl = asset?.browser_download_url;
        const expectedPath = `/${OWNER}/${REPO}/releases/download/v${tag}/${assetName}`;
        const url = downloadUrl ? new URL(downloadUrl) : null;
        if (
          !asset ||
          !expectedDigest ||
          !url ||
          url.protocol !== "https:" ||
          url.hostname !== "github.com" ||
          url.username !== "" ||
          url.password !== "" ||
          url.port !== "" ||
          url.search !== "" ||
          url.hash !== "" ||
          url.pathname.toLowerCase() !== expectedPath.toLowerCase()
        ) {
          throw new Error("official installer or SHA-256 digest is unavailable");
        }
        if ((asset.size ?? 0) > MAX_INSTALLER_BYTES)
          throw new Error("installer exceeds size limit");
        const download = await fetch(url, {
          signal: AbortSignal.timeout(120_000),
          redirect: "follow",
        });
        if (!download.ok) throw new Error("installer download failed");
        const contentLength = Number(download.headers.get("content-length") ?? 0);
        if (contentLength > MAX_INSTALLER_BYTES) throw new Error("installer exceeds size limit");
        if (!download.body) throw new Error("installer response is empty");
        const reader = download.body.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          totalBytes += value.byteLength;
          if (totalBytes > MAX_INSTALLER_BYTES) {
            await reader.cancel();
            throw new Error("installer exceeds size limit");
          }
          chunks.push(value);
        }
        const bytes = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        if (bytes.byteLength === 0 || bytes.byteLength > MAX_INSTALLER_BYTES)
          throw new Error("installer size is invalid");
        const actualDigest = createHash("sha256").update(bytes).digest("hex");
        if (actualDigest !== expectedDigest)
          throw new Error("installer SHA-256 verification failed");

        const directory = join(tmpdir(), `vyline-update-${randomUUID()}`);
        await mkdir(directory, { recursive: false });
        const installer = join(directory, assetName);
        await writeFile(installer, bytes, { flag: "wx", mode: 0o700 });
        const args = ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/RELAUNCH=1"];
        if (process.env.VYLINE_LOG_DIR)
          args.push(`/LOG=${join(process.env.VYLINE_LOG_DIR, "update.log")}`);
        Bun.spawn([installer, ...args], {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          windowsHide: false,
          detached: true,
        });
        return success(c, { launched: true }, 202);
      } catch (error) {
        return fail(c, 502, error instanceof Error ? error.message : "installer launch failed");
      }
    },
  );
