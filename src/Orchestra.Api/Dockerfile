FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build

# Cache-bust + traceability (passed by deploy.sh: --build-arg GIT_SHA / BUILD_DATE)
ARG GIT_SHA=unknown
ARG BUILD_DATE=unknown

# Install Node.js for SPA build
RUN curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
    && apt-get install -y nodejs

WORKDIR /src

# Copy project files for restore
COPY Orchestra.ServiceDefaults/Orchestra.ServiceDefaults.csproj Orchestra.ServiceDefaults/
COPY Orchestra.Shared/Orchestra.Shared.csproj Orchestra.Shared/
COPY Orchestra.Api/Orchestra.Api.csproj Orchestra.Api/
RUN dotnet restore Orchestra.Api/Orchestra.Api.csproj

# Copy source and build SPA + API
COPY Orchestra.ServiceDefaults/ Orchestra.ServiceDefaults/
COPY Orchestra.Shared/ Orchestra.Shared/
COPY Orchestra.Api/ Orchestra.Api/
COPY Orchestra.Web/ Orchestra.Web/

# SPA built here; Orchestra.Api.csproj skips duplicate npm build when DOTNET_RUNNING_IN_CONTAINER=true
RUN echo "SPA build GIT_SHA=${GIT_SHA} BUILD_DATE=${BUILD_DATE}" \
    && cd Orchestra.Web && npm ci --legacy-peer-deps --silent && npm run build

ENV DOTNET_RUNNING_IN_CONTAINER=true
RUN dotnet publish Orchestra.Api/Orchestra.Api.csproj -c Release -o /app/publish

# Runtime image with aca CLI
FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble AS final

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && curl -fsSL https://aka.ms/aca-cli-install | sh \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=build /app/publish .
COPY Orchestra.Api/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
