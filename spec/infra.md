# Infrastructure

## Philosophy

Everything goes through **Aspire**. One AppHost project defines all resources, service references, and dependencies. Local dev uses Docker containers and emulators. Cloud deploy targets Azure Container Apps + ACA Sandboxes via Aspire's Azure provisioning.

No manual ARM/Bicep. No Kubernetes. No Terraform (for now).

---

## Aspire AppHost Layout

```
Orchestra.AppHost/
  Program.cs                    ← resource graph
  Orchestra.AppHost.csproj

Orchestra.Web/                  ← Frontend (Blazor or Node)
Orchestra.Api/                  ← Orchestrator API (ASP.NET Core)
Orchestra.Worker.Image/         ← Dockerfile for the pi worker sandbox
Orchestra.ServiceDefaults/      ← Shared telemetry, health, resilience
```

### AppHost Resource Graph (Local)

```csharp
// Program.cs sketch
var builder = DistributedApplication.CreateBuilder(args);

// Infrastructure
var sql = builder.AddSqlServer("sql")
    .AddDatabase("orchestradb");

var serviceBus = builder.AddAzureServiceBus("messaging")
    .AddQueue("job-events");

var storage = builder.AddAzureStorage("artifacts")
    .AddBlobs("sessions");

// API
var api = builder.AddProject<Projects.Orchestra_Api>("api")
    .WithReference(sql)
    .WithReference(serviceBus)
    .WithReference(storage);

// Frontend
var web = builder.AddProject<Projects.Orchestra_Web>("web")
    .WithReference(api);

builder.Build().Run();
```

**Local dev notes:**
- `AddSqlServer` spins up a SQL Server container automatically
- `AddAzureServiceBus` uses the Azure Service Bus emulator (or azurite for local)
- Worker sandboxes are NOT in the AppHost graph — they are provisioned at runtime by the API
- For local testing of the worker image, use `docker run` manually or a dev-time Docker resource

### Cloud Deploy (Azure Container Apps)

Aspire's `azd` integration generates Bicep from the AppHost resource graph.

```bash
azd init      # detects Aspire project
azd provision # provisions Azure resources
azd deploy    # builds + pushes container images, deploys to ACA
```

**Cloud resource mapping:**
| Aspire Resource | Azure Resource |
|-----------------|---------------|
| `Orchestra.Api` | Azure Container App |
| `Orchestra.Web` | Azure Container App |
| `sql` | Azure SQL Flexible Server |
| `messaging` | Azure Service Bus (Standard) |
| `artifacts` | Azure Storage Account |

**Worker sandboxes** are NOT deployed by Aspire — they are provisioned at runtime by the Orchestrator API using the ACA Sandbox API. The worker Docker image is built and pushed to Azure Container Registry as part of `azd deploy`.

---

## Azure Resources Summary

| Resource | SKU / Tier | Notes |
|----------|-----------|-------|
| Azure Container Apps Environment | Consumption | Hosts Frontend + Orchestrator |
| ACA Sandbox Group | Standard (microVM) | Worker execution environment |
| Azure AI Foundry | Standard | Model deployment target |
| Azure SQL | Basic / S0 | Job and session metadata |
| Azure Service Bus | Standard | Job event streaming |
| Azure Blob Storage | LRS | Pi session JSONL artifacts |
| Azure Container Registry | Basic | Worker image repository |
| Entra ID App Registration | N/A | Frontend + API auth |
| Azure Key Vault | Standard | ADO SP secret storage |

---

## Local Development Setup

### Prerequisites
- Docker Desktop (for SQL Server container)
- .NET 9 SDK
- Node.js 22+ (if frontend is Next.js)
- `aca` CLI installed and authenticated
- `az` CLI installed and `az login` done (for Foundry + managed identity simulation)
- Aspire workload: `dotnet workload install aspire`

### First Run
```bash
cd Orchestra.AppHost
dotnet run
# Aspire dashboard opens at https://localhost:15888
```

### Testing the Worker Image Locally
```bash
cd Orchestra.Worker.Image
docker build -t orchestra-worker .

# Test with local ADO PAT and Azure CLI auth
docker run --rm -it \
  -e ADO_PAT=<your-pat> \
  -e AZURE_FOUNDRY_RESOURCE_ID=<resource> \
  -e AZURE_FOUNDRY_PROJECT_ID=<project> \
  orchestra-worker
```

> For full local managed identity simulation, use `az login` and mount `~/.azure` into the container, or use a dev service principal with env vars.

---

## Worker Image

### Dockerfile (sketch)

```dockerfile
FROM node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates git ripgrep curl jq \
    && rm -rf /var/lib/apt/lists/*

# Install pi and the Azure Foundry extension
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent
RUN npm install -g pi-azure-foundry

# Baked-in pi-azure-foundry config (no secrets)
COPY azure-foundry.config.json /root/.pi/azure-foundry.config.json

# Startup script
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

WORKDIR /workspace
ENTRYPOINT ["/entrypoint.sh"]
```

### entrypoint.sh (sketch)

```bash
#!/bin/bash
set -e

# 1. Clone the repo (credentials injected via env by Orchestrator)
git clone "$REPO_URL" /workspace
cd /workspace
[ -n "$REPO_BRANCH" ] && git checkout "$REPO_BRANCH"

# 2. Start pi in RPC mode, wrapped with WebSocket shim
exec pi --mode rpc \
  --session-dir /sessions \
  --cwd /workspace
```

> The WebSocket shim is a thin Node.js wrapper that bridges pi's stdin/stdout to a WebSocket server on a known port. Orchestrator connects to this port via the ACA sandbox port exposure API.

### WebSocket Shim (sketch)

```javascript
// shim.js — wraps pi --mode rpc in a WebSocket server
import { WebSocketServer } from 'ws';
import { spawn } from 'child_process';

const pi = spawn('pi', ['--mode', 'rpc', '--session-dir', '/sessions', '--cwd', '/workspace'], {
  stdio: ['pipe', 'pipe', 'inherit']
});

const wss = new WebSocketServer({ port: 8765 });
wss.on('connection', ws => {
  // Orchestrator → pi
  ws.on('message', msg => pi.stdin.write(msg + '\n'));
  // pi → Orchestrator
  pi.stdout.on('data', chunk => ws.send(chunk.toString()));
});
```

---

## Environment Variables (Orchestrator API)

| Variable | Source | Description |
|----------|--------|-------------|
| `AZURE_SUBSCRIPTION_ID` | Aspire / ACA env | `32eb45e9-dda3-45f8-9574-c6f85cafee1a` |
| `ACA_SANDBOX_GROUP` | Aspire / ACA env | Name of the sandbox group |
| `ACA_RESOURCE_GROUP` | Aspire / ACA env | Resource group containing sandbox group |
| `ADO_SP_CLIENT_ID` | Aspire / Key Vault ref | Service principal for ADO access |
| `ADO_SP_SECRET` | Key Vault | SP secret for ADO PAT generation |
| `ADO_ORGANIZATION_URL` | App config | Base URL for ADO REST API |
| `WORKER_IMAGE` | Aspire / ACR | Full image reference for worker Docker image |

---

## Deployment Checklist

### One-time Azure Setup
- [ ] Create Entra app registration for frontend + API
- [ ] Create ACA Sandbox Group with system-assigned managed identity
- [ ] Grant sandbox MI `Cognitive Services OpenAI User` on Foundry resource
- [ ] Request ADO service principal from Entra team + grant `vso.code` read
- [ ] Create Key Vault + grant Orchestrator MI read access to secrets
- [ ] Set up Azure Container Registry

### Per-deploy (via azd)
- [ ] `azd provision` — creates/updates Azure resources
- [ ] `azd deploy` — builds images, deploys ACA containers
- [ ] Smoke test: login → browse repos → submit a job → watch output
