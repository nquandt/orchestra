FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build

# Cache-bust + traceability (passed by deploy.sh: --build-arg GIT_SHA / BUILD_DATE)
ARG GIT_SHA=unknown
ARG BUILD_DATE=unknown

# Bun workspace install + SPA build (no Node.js)
RUN apt-get update && apt-get install -y --no-install-recommends curl unzip \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL https://bun.sh/install | bash
ENV PATH="/root/.bun/bin:${PATH}"

WORKDIR /src

# Bun workspaces — package.json stubs for lockfile resolution, then full Web sources
COPY package.json bun.lock bunfig.toml ./
COPY src/Orchestra.ApiContract/package.json src/Orchestra.ApiContract/
COPY src/Orchestra.Agent/package.json src/Orchestra.Agent/
COPY src/Orchestra.AgentClient/package.json src/Orchestra.AgentClient/
COPY src/Orchestra.Harness/package.json src/Orchestra.Harness/
COPY src/Orchestra.Cli/package.json src/Orchestra.Cli/
COPY src/Orchestra.Pipeline/package.json src/Orchestra.Pipeline/
COPY src/Orchestra.Web/package.json src/Orchestra.Web/
COPY src/Orchestra.Worker/package.json src/Orchestra.Worker/
# Local-dev postinstall (scripts/link-workspace-packages.sh) is skipped here —
# container installs are fresh and do not hit Bun's stale .bun cache issue.
RUN bun install --frozen-lockfile --ignore-scripts

# Copy project files for restore
COPY src/Orchestra.ServiceDefaults/Orchestra.ServiceDefaults.csproj src/Orchestra.ServiceDefaults/
COPY src/Orchestra.Domain/Orchestra.Domain.csproj src/Orchestra.Domain/
COPY src/Orchestra.Data/Orchestra.Data.csproj src/Orchestra.Data/
COPY src/Orchestra.Orchestration/Orchestra.Orchestration.csproj src/Orchestra.Orchestration/
COPY src/Orchestra.Api/Orchestra.Api.csproj src/Orchestra.Api/
RUN dotnet restore src/Orchestra.Api/Orchestra.Api.csproj

# Copy source and build SPA + API
COPY src/Orchestra.ServiceDefaults/ src/Orchestra.ServiceDefaults/
COPY src/Orchestra.Domain/ src/Orchestra.Domain/
COPY src/Orchestra.Data/ src/Orchestra.Data/
COPY src/Orchestra.Orchestration/ src/Orchestra.Orchestration/
COPY src/Orchestra.Api/ src/Orchestra.Api/
COPY src/Orchestra.ApiContract/ src/Orchestra.ApiContract/
# Web imports @orchestra/agent-client/remote (→ harness → pipeline for validation-directive)
COPY src/Orchestra.Agent/ src/Orchestra.Agent/
COPY src/Orchestra.Harness/ src/Orchestra.Harness/
COPY src/Orchestra.Pipeline/ src/Orchestra.Pipeline/
COPY src/Orchestra.AgentClient/ src/Orchestra.AgentClient/
COPY src/Orchestra.Web/ src/Orchestra.Web/

# SPA built here; Orchestra.Api.csproj skips duplicate bun build when DOTNET_RUNNING_IN_CONTAINER=true
RUN echo "SPA build GIT_SHA=${GIT_SHA} BUILD_DATE=${BUILD_DATE}" \
    && bun run --cwd src/Orchestra.Web build

ENV DOTNET_RUNNING_IN_CONTAINER=true
RUN dotnet publish src/Orchestra.Api/Orchestra.Api.csproj -c Release -o /app/publish

# Runtime image with aca CLI
FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble AS final

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && curl -fsSL https://aka.ms/aca-cli-install | sh \
    && rm -rf /var/lib/apt/lists/*

# Local stack only. DockerSandboxService shells out to `docker` to run worker containers against the
# host daemon; without the client binary every local provision fails at Process.Start with
# "No such file or directory", which is why the compose stack has never provisioned a sandbox.
#
# Deliberately opt-in and defaulted off: production uses AcaSandboxService and has no docker socket,
# so shipping a client that can reach one would add a container-escape tool to the deployed image for
# no benefit. deploy.sh never passes this, so the deployed image is unchanged.
ARG INSTALL_DOCKER_CLI=false
RUN if [ "$INSTALL_DOCKER_CLI" = "true" ]; then \
      set -eux; \
      case "$(dpkg --print-architecture)" in \
        amd64) DOCKER_ARCH=x86_64 ;; \
        arm64) DOCKER_ARCH=aarch64 ;; \
        *) echo "unsupported arch for docker CLI" >&2; exit 1 ;; \
      esac; \
      apt-get update && apt-get install -y --no-install-recommends curl ca-certificates; \
      curl -fsSL "https://download.docker.com/linux/static/stable/${DOCKER_ARCH}/docker-27.3.1.tgz" \
        | tar xz -C /usr/local/bin --strip-components=1 docker/docker; \
      rm -rf /var/lib/apt/lists/*; \
      docker --version; \
    fi

WORKDIR /app
COPY --from=build /app/publish .
COPY src/Orchestra.Api/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
