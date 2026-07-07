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

WORKDIR /app
COPY --from=build /app/publish .
COPY Orchestra.Processor/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
