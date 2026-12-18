# Vyline on Cloudflare

Cloudflare Workers routes traffic to one Cloudflare Container running the existing Bun backend and bundled desktop UI. The normal local workflow (`bun run dev`) is unchanged.

The container mounts a dedicated R2 bucket at `/mnt/vyline` for account data, session tokens, chat history, backups, media, and caches. Use a bucket reserved for this Vyline instance and an R2 API token limited to that bucket. The mount uses FUSE, so it has higher latency and weaker filesystem semantics than local disk; this deployment is intended for personal use and a single container instance. The SQLite database is the exception: it lives on the container's local disk (`VYLINE_SQLITE_PATH=/app/data/vyline.sqlite`) in WAL mode and is continuously replicated to the same R2 bucket by [Litestream](https://litestream.io) (see `litestream.yml`); `start.sh` restores it before the backend starts. Keep independent Vyline backups and do not run multiple containers against the same bucket.

## Prerequisites

- Cloudflare Workers Paid plan with Containers enabled
- Docker Desktop or another Docker-compatible engine
- Wrangler 4.136.0 or later
- One R2 bucket and an R2 API token with read/write access to that bucket
- A custom domain protected by Cloudflare Access

## Configure and deploy

Run these commands from the repository root:

```sh
npm install --prefix Vyline/cloudflare --workspaces=false
cd Vyline/cloudflare
npm exec -- wrangler r2 bucket create vyline-data
```

Set `R2_ACCOUNT_ID` and `R2_BUCKET_NAME` in `wrangler.jsonc` under `vars`, then store the R2 credentials as secrets:

```sh
npm exec -- wrangler secret put AWS_ACCESS_KEY_ID
npm exec -- wrangler secret put AWS_SECRET_ACCESS_KEY
npm run dev
```

For deployment, configure a custom domain for the Worker and require Cloudflare Access on that hostname before exposing Vyline. `workers.dev` and preview URLs are disabled. Then run:

```sh
npm run deploy
```

The Worker sends all paths, including the UI and WebSocket endpoints, to the same container. Keep `max_instances` at `1`: this configuration uses one persistent filesystem mount for the account data.

## Local and cloud behavior

- Local primary workflow: `bun run dev` from the repository root; data stays in the existing local `Vyline/backend/data` directories.
- Cloudflare preview: `npm run dev`; it builds the same container and requires Docker plus R2 credentials in `.dev.vars`.
- Cloudflare deployment: `npm run deploy`; the running backend and frontend are served from the container.
- Cloudflare SQLite runs on the container's local disk with the default WAL journaling and is replicated to R2 by Litestream; the JSON stores, media, and caches stay on the FUSE mount under `/mnt/vyline`.
- Sleep behavior: the container sleeps after 30 minutes without requests (`sleepAfter = "30m"` in `worker.ts`). While asleep the backend stops and the LINE session is disconnected, so incoming messages and polling pause until the next request wakes the container (a cold start takes a few seconds). This deployment therefore does not provide the always-on single instance that `docs/deployment/paas.md` assumes for other PaaS targets; use it only when an occasional wake-up delay is acceptable.

Do not use a public Worker hostname without Cloudflare Access. Vyline stores LINE session tokens and message/media data in the configured R2 bucket.

## Backend-side Access verification (optional)

Access is enforced at the Cloudflare edge, but the backend can also verify the `Cf-Access-Jwt-Assertion` header itself, so a request that reaches the origin without passing Access is rejected even though it arrives from the local `cloudflared` process. For this preset, add both values to `vars` in `wrangler.jsonc` (the Worker forwards them to the container as environment variables of the same name):

- `VYLINE_CF_ACCESS_TEAM_DOMAIN` — your Access team domain, e.g. `your-team.cloudflareaccess.com`
- `VYLINE_CF_ACCESS_AUD` — the application audience (AUD) tag of the Access application protecting the custom domain (Zero Trust → Access → Applications → your application → Overview)

For non-Cloudflare deployments, set the same two environment variables on the backend process directly.

When both are set, every HTTP request — including the call WebSocket upgrade, which is handled outside the HTTP router — must carry a valid Access JWT (RS256 signature verified against the team JWKS, issuer and audience checked); anything else is rejected with 401. The single exception is `GET /healthz`, which returns no sensitive data and stays reachable for platform health checks. JWKS is always fetched over HTTPS, even if the team domain is written with an `http://` scheme. Setting only one of the two is treated as a misconfiguration and all requests are rejected with 503. Leave both unset to keep edge-only enforcement.
