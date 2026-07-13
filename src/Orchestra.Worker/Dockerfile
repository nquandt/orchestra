# Worker sandbox image. Build context is the REPO ROOT (bun workspace layout):
#   docker build -t orchestra-worker -f src/Orchestra.Worker/Dockerfile .
FROM oven/bun:1-debian

# libicu (version-agnostic — libicu72 on bookworm, libicu76 on trixie): required
# by the dotnet SDK the pipeline runner provisions on demand.
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates git ripgrep curl jq \
    && apt-get install -y --no-install-recommends \
       "$(apt-cache search -n '^libicu[0-9]+$' | awk '{print $1}' | sort -V | tail -1)" \
    && rm -rf /var/lib/apt/lists/*

# Docker Engine + compose (spec/sandbox-docker.md). In ACA Sandboxes the image is the
# microVM rootfs, so dockerd runs as plain root — no privileged mode exists or is needed.
# Locally, DockerSandboxService starts worker containers with --privileged for parity.
RUN install -m 0755 -d /etc/apt/keyrings \
    && curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo $VERSION_CODENAME) stable" \
       > /etc/apt/sources.list.d/docker.list \
    && apt-get update && apt-get install -y --no-install-recommends \
       docker-ce docker-ce-cli containerd.io docker-compose-plugin \
    && rm -rf /var/lib/apt/lists/*

# Local dind: inner image storage cannot live on the container's own overlayfs
# (overlay-on-overlay is EINVAL). An anonymous volume gives it a real filesystem.
# Harmless in cloud sandboxes, where the image is the microVM rootfs.
VOLUME /var/lib/docker

# The image mirrors the repo's bun workspace: one root install, workspace:* deps
# resolve as symlinks into src/Orchestra.* — no per-package copies to go stale.
WORKDIR /opt/orchestra
COPY package.json bun.lock bunfig.toml ./
COPY src/Orchestra.Agent/package.json        src/Orchestra.Agent/
COPY src/Orchestra.AgentClient/package.json  src/Orchestra.AgentClient/
COPY src/Orchestra.ApiContract/package.json  src/Orchestra.ApiContract/
COPY src/Orchestra.Cli/package.json          src/Orchestra.Cli/
COPY src/Orchestra.Harness/package.json      src/Orchestra.Harness/
COPY src/Orchestra.Pipeline/package.json     src/Orchestra.Pipeline/
COPY src/Orchestra.Web/package.json          src/Orchestra.Web/
COPY src/Orchestra.Worker/package.json       src/Orchestra.Worker/
# Skip local-dev postinstall (see src/Orchestra.Api/Dockerfile).
RUN bun install --production --ignore-scripts

# Sources — Bun runs TypeScript directly, no build step. (Web sources are not
# needed in the worker; its package.json above only satisfies the workspace set.)
COPY src/Orchestra.Agent/        src/Orchestra.Agent/
COPY src/Orchestra.AgentClient/  src/Orchestra.AgentClient/
COPY src/Orchestra.ApiContract/  src/Orchestra.ApiContract/
COPY src/Orchestra.Cli/          src/Orchestra.Cli/
COPY src/Orchestra.Harness/      src/Orchestra.Harness/
COPY src/Orchestra.Pipeline/     src/Orchestra.Pipeline/
COPY src/Orchestra.Worker/       src/Orchestra.Worker/

# Agent + orca wrappers on PATH (the agent invokes `orca` directly).
RUN printf '#!/bin/bash\nexec bun /opt/orchestra/src/Orchestra.Agent/src/cli.ts "$@"\n' > /usr/local/bin/orchestra-agent \
    && printf '#!/bin/bash\nexec bun /opt/orchestra/src/Orchestra.Cli/src/index.ts "$@"\n' > /usr/local/bin/orca \
    && chmod +x /usr/local/bin/orchestra-agent /usr/local/bin/orca

ENV NODE_PATH=/opt/orchestra/node_modules

# Thin launcher at a stable path — the orchestrator execs /opt/orchestra/entrypoint.sh.
RUN cp src/Orchestra.Worker/entrypoint.sh /opt/orchestra/entrypoint.sh && chmod +x /opt/orchestra/entrypoint.sh

WORKDIR /sandbox

# Do not set ENTRYPOINT. ACA sandboxes boot with `tini -- sleep infinity`; the orchestrator
# starts the worker explicitly (ACA: sandbox exec; local: docker run … entrypoint.sh).
# A baked-in ENTRYPOINT risks double-start races when combined with sandbox exec.
CMD ["sleep", "infinity"]
