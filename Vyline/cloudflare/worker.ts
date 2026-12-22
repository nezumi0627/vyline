import { Container } from "@cloudflare/containers";

interface Env {
  VYLINE_CONTAINER: DurableObjectNamespace<VylineContainer>;
  AWS_ACCESS_KEY_ID: string;
  AWS_SECRET_ACCESS_KEY: string;
  R2_ACCOUNT_ID: string;
  R2_BUCKET_NAME: string;
  VYLINE_CF_ACCESS_TEAM_DOMAIN?: string;
  VYLINE_CF_ACCESS_AUD?: string;
}

export class VylineContainer extends Container<Env> {
  defaultPort = 3001;
  sleepAfter = "30m";
  enableInternet = true;
  envVars: Record<string, string> = {
    AWS_ACCESS_KEY_ID: this.env.AWS_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: this.env.AWS_SECRET_ACCESS_KEY,
    R2_ACCOUNT_ID: this.env.R2_ACCOUNT_ID,
    R2_BUCKET_NAME: this.env.R2_BUCKET_NAME,
    NODE_ENV: "production",
    PORT: "3001",
    VYLINE_HOST: "0.0.0.0",
    VYLINE_LAN_ACCESS: "false",
    // S-01: 公開デプロイのマーカー。バックエンドはこの値がある場合、
    // Cloudflare Access の両変数なしでは起動しない (fail-closed)。
    VYLINE_CONTAINER: "1",
    VYLINE_DISABLE_WATCH: "1",
    VYLINE_DATA_DIR: "/mnt/vyline/data",
    // SQLite stays on the container's local disk in WAL mode and is
    // replicated to R2 by Litestream; object-backed FUSE is not safe
    // for WAL sidecar files.
    VYLINE_SQLITE_PATH: "/app/data/vyline.sqlite",
    VYLINE_STORAGE_DIR: "/mnt/vyline/storage",
    VYLINE_CDN_CACHE_DIR: "/mnt/vyline/storage/cache/cdn-cache",
    VYLINE_ICON_CACHE_DIR: "/mnt/vyline/storage/cache/icons",
    VYLINE_MEDIA_STORAGE_DIR: "/mnt/vyline/storage/saved-media",
    // Backend-side Cloudflare Access verification: forwarded only when
    // set as Worker vars, each independently, so a half configuration
    // still reaches the backend and fails closed (503 / 起動拒否)。
    ...(this.env.VYLINE_CF_ACCESS_TEAM_DOMAIN
      ? { VYLINE_CF_ACCESS_TEAM_DOMAIN: this.env.VYLINE_CF_ACCESS_TEAM_DOMAIN }
      : {}),
    ...(this.env.VYLINE_CF_ACCESS_AUD
      ? { VYLINE_CF_ACCESS_AUD: this.env.VYLINE_CF_ACCESS_AUD }
      : {}),
  };
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    // S-01: Cloudflare プリセットを構造上 fail-closed にする。Access の
    // 両変数が Worker vars に未設定なら、コンテナへは転送しない。
    // /healthz だけは機密を返さないため通す (プラットフォームの死活監視用)。
    if (!env.VYLINE_CF_ACCESS_TEAM_DOMAIN || !env.VYLINE_CF_ACCESS_AUD) {
      if (new URL(request.url).pathname !== "/healthz") {
        return Promise.resolve(
          Response.json(
            { ok: false, error: "cloudflare access is not configured for this deployment" },
            { status: 403 },
          ),
        );
      }
    }
    return env.VYLINE_CONTAINER.getByName("vyline").fetch(request);
  },
} satisfies ExportedHandler<Env>;
