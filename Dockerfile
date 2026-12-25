# Vyline — Bun ベースの軽量ランタイムイメージ
# ビルド: docker build -t vyline .
# 実行:  docker run -p 127.0.0.1:3000:3000 -v ./data:/app/data vyline

ARG BUN_VERSION=1.5.0
FROM oven/bun:${BUN_VERSION} AS deps
WORKDIR /app
COPY package.json bun.lock* ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/plugin-sdk/package.json packages/plugin-sdk/
COPY packages/themes/package.json packages/themes/
RUN bun install --ignore-scripts

FROM deps AS prod-deps
RUN rm -rf node_modules packages/*/node_modules \
  && bun install --production --ignore-scripts

FROM oven/bun:${BUN_VERSION} AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/packages ./packages
COPY . .
RUN bun run build

FROM oven/bun:${BUN_VERSION} AS runtime
ARG VYLINE_VERSION=dev
WORKDIR /app
ENV NODE_ENV=production \
    VYLINE_VERSION=${VYLINE_VERSION} \
    VYLINE_HOST=0.0.0.0 \
    PORT=3000 \
    VYLINE_DATA_DIR=/app/data \
    VYLINE_STORAGE_DIR=/app/storage \
    VYLINE_CDN_CACHE_DIR=/app/storage/cache/cdn-cache \
    VYLINE_ICON_CACHE_DIR=/app/storage/cache/icons \
    VYLINE_MEDIA_STORAGE_DIR=/app/storage/saved-media
LABEL org.opencontainers.image.title="Vyline" \
      org.opencontainers.image.source="https://github.com/nezumi0627/vyline" \
      org.opencontainers.image.version="${VYLINE_VERSION}"
RUN apt-get update \
  && apt-get upgrade -y \
  && apt-get install -y --no-install-recommends gosu \
  && rm -rf /var/lib/apt/lists/*
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/openapi.yaml ./openapi.yaml
COPY --from=build /app/src/backend ./src/backend
COPY --from=build /app/src/types ./src/types
COPY --from=build /app/src/desktop/dist ./src/desktop/dist
COPY docker-entrypoint.sh /usr/local/bin/vyline-entrypoint
RUN mkdir -p /app/data /app/storage \
  && chown -R bun:bun /app/data /app/storage \
  && chmod 0755 /usr/local/bin/vyline-entrypoint
EXPOSE 3000
STOPSIGNAL SIGTERM
VOLUME ["/app/data", "/app/storage"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD bun -e 'fetch("http://127.0.0.1:"+(process.env.PORT||3000)+"/healthz").then(function(r){process.exit(r.ok?0:1)},function(){process.exit(1)})'
ENTRYPOINT ["/usr/local/bin/vyline-entrypoint"]
CMD ["bun", "src/backend/index.ts"]
