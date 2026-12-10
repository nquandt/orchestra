# orchestra-control and its web app (docs/orchestra.md). Build from the repository root:
#   docker build -f images/orchestra/Dockerfile -t orchestra-control .
# The image is the same in each environment: the tenant, the app registration and the database come from variables
# (services/orchestra-control/src/config.ts), set by scripts/deploy-orchestra.ts from a deploy profile.

# Litestream keeps the SQLite file in Blob Storage (the default store; @orchestra/handoff). The same stage, version and
# checksums as images/control/Dockerfile: the program and the VFS extension (for reads directly from Blob Storage).
FROM debian:bookworm-slim AS litestream
ARG LITESTREAM_VERSION=0.5.18
ARG LITESTREAM_SHA256=d3687b9fd0f2e9426bbd3da828429ff3f1dfc5c9b74d54fdf028e4ee510e7dea
ARG LITESTREAM_VFS_SHA256=a187cbbfa786d689e74a32b19ccf3342c50f5d1ed03bcc2933192ce2f15a6549
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/litestream
RUN base=https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}  && curl -fsSL -o program.tar.gz ${base}/litestream-${LITESTREAM_VERSION}-linux-x86_64.tar.gz  && curl -fsSL -o vfs.tar.gz ${base}/litestream-vfs-v${LITESTREAM_VERSION}-linux-amd64.tar.gz  && echo "${LITESTREAM_SHA256}  program.tar.gz" | sha256sum -c -  && echo "${LITESTREAM_VFS_SHA256}  vfs.tar.gz" | sha256sum -c -  && tar xzf program.tar.gz litestream && tar xzf vfs.tar.gz litestream.so  && rm program.tar.gz vfs.tar.gz

# The web app (apps/orchestra-web), served by the service under /app/.
# One lockfile for the repository: copy the root package.json, bun.lock and each workspace package.json first.
FROM oven/bun:1.3-slim AS web
WORKDIR /repo
COPY package.json bun.lock ./
COPY packages/client-core/package.json ./packages/client-core/package.json
COPY packages/ui-session/package.json ./packages/ui-session/package.json
COPY packages/entra/package.json ./packages/entra/package.json
COPY packages/handoff/package.json ./packages/handoff/package.json
COPY packages/orchestra-contract/package.json ./packages/orchestra-contract/package.json
COPY packages/repo-key/package.json ./packages/repo-key/package.json
COPY apps/orchestra-web/package.json ./apps/orchestra-web/package.json
COPY services/orchestra-control/package.json ./services/orchestra-control/package.json
RUN bun install --frozen-lockfile --filter orchestra-web
COPY apps/orchestra-web/index.html apps/orchestra-web/tsconfig.json apps/orchestra-web/vite.config.ts ./apps/orchestra-web/
COPY apps/orchestra-web/public ./apps/orchestra-web/public
COPY apps/orchestra-web/src ./apps/orchestra-web/src
COPY packages/client-core/src ./packages/client-core/src
COPY packages/ui-session/src ./packages/ui-session/src
COPY packages/orchestra-contract/src ./packages/orchestra-contract/src
WORKDIR /repo/apps/orchestra-web
RUN bun run build

FROM oven/bun:1.3-slim
# Litestream needs the certificates of the public authorities for Blob Storage.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=litestream /opt/litestream /opt/litestream
WORKDIR /app
COPY package.json bun.lock ./
COPY packages/client-core/package.json ./packages/client-core/package.json
COPY packages/ui-session/package.json ./packages/ui-session/package.json
COPY packages/entra/package.json ./packages/entra/package.json
COPY packages/handoff/package.json ./packages/handoff/package.json
COPY packages/orchestra-contract/package.json ./packages/orchestra-contract/package.json
COPY packages/repo-key/package.json ./packages/repo-key/package.json
COPY apps/orchestra-web/package.json ./apps/orchestra-web/package.json
COPY services/orchestra-control/package.json ./services/orchestra-control/package.json
# Only the service and the packages it uses. No sand code (src/) is in this image.
RUN bun install --frozen-lockfile --production --filter orchestra-control
COPY packages/entra/src ./packages/entra/src
COPY packages/handoff/src ./packages/handoff/src
COPY packages/repo-key/src ./packages/repo-key/src
COPY packages/orchestra-contract/src ./packages/orchestra-contract/src
COPY services/orchestra-control/src ./services/orchestra-control/src
COPY --from=web /repo/apps/orchestra-web/dist ./apps/orchestra-web/dist
# A deploy refuses the dev sign-in and a memory database (config.ts).
ENV ORCHESTRA_PRODUCTION=1 PORT=8080 ORCHESTRA_WEB_DIR=/app/apps/orchestra-web/dist     PATH=/opt/litestream:$PATH LITESTREAM_VFS=/opt/litestream/litestream.so
USER bun
EXPOSE 8080
CMD ["bun", "services/orchestra-control/src/main.ts"]
