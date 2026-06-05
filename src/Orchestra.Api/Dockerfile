FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build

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

RUN cd Orchestra.Web && npm ci --legacy-peer-deps --silent && npm run build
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
