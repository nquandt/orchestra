FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build

WORKDIR /src

COPY Orchestra.ServiceDefaults/Orchestra.ServiceDefaults.csproj Orchestra.ServiceDefaults/
COPY Orchestra.Domain/Orchestra.Domain.csproj Orchestra.Domain/
COPY Orchestra.Data/Orchestra.Data.csproj Orchestra.Data/
COPY Orchestra.Orchestration/Orchestra.Orchestration.csproj Orchestra.Orchestration/
COPY Orchestra.Processor/Orchestra.Processor.csproj Orchestra.Processor/
RUN dotnet restore Orchestra.Processor/Orchestra.Processor.csproj

COPY Orchestra.ServiceDefaults/ Orchestra.ServiceDefaults/
COPY Orchestra.Domain/ Orchestra.Domain/
COPY Orchestra.Data/ Orchestra.Data/
COPY Orchestra.Orchestration/ Orchestra.Orchestration/
COPY Orchestra.Processor/ Orchestra.Processor/

RUN dotnet publish Orchestra.Processor/Orchestra.Processor.csproj -c Release -o /app/publish

FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble AS final

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && curl -fsSL https://aka.ms/aca-cli-install | sh \
    && rm -rf /var/lib/apt/lists/*

# Local stack only — see the identical block in src/Orchestra.Api/Dockerfile for why this is opt-in.
# The Processor provisions MOST jobs (TaskSchedulerService), so without this the scheduled-job half of
# the lifecycle cannot run locally at all.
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
COPY Orchestra.Processor/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
