# Infrastructure

## Philosophy

Everything goes through **Aspire**. One AppHost project defines all resources, service references, and dependencies. Local dev uses Docker containers and emulators. Cloud deploy targets Azure Container Apps + ACA Sandboxes via Aspire's Azure provisioning.

No manual ARM/Bicep. No Kubernetes. No Terraform (for now).

---

## Current State (Local Dev — Working ✅)

```
Orchestra.AppHost/
  AppHost.cs                    ← resource graph (API + Processor)
  Orchestra.AppHost.csproj

Orchestra.Api/                  ← ASP.NET Core API + serves React SPA
Orchestra.Processor/            ← Background worker service
Orchestra.Shared/               ← Domain models, DbContext (SQLite)
Orchestra.Web/                  ← React SPA (built, served as static files)
Orchestra.Worker/               ← Dockerfile for pi agent containers
Orchestra.ServiceDefaults/      ← Shared telemetry, health
```

**How it runs today:**
- `dotnet run --project src/Orchestra.AppHost` starts API + Processor via Aspire
- API serves the built React SPA at `/` and API endpoints at `/api/*`
- Worker containers are spawned as Docker containers per job by `DockerSandboxService`
- SQLite database at repo root (`orchestra.db`)
- Foundry credentials from `.env` file (API key auth)

---

## Cloud Deploy Plan (Phase 8)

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

The cloud deploy creates a **dedicated resource group** with everything Orchestra needs:

| Resource | Purpose | Notes |
|----------|---------|-------|
| Resource Group | `orchestra-rg` | All Orchestra resources in one place |
| Azure Container Apps Environment | Hosts API + Processor | Aspire publish target |
| ACA Sandbox Group | Worker execution (pi agents) | New group, not the test `sandbox-group-c240` |
| Azure AI Foundry | Model provider | New resource with `gpt-5.4-nano` deployed |
| Azure SQL | Job/task/project state | Replaces SQLite |
| Azure Container Registry | Worker image | Push `orchestra-worker` image here |
| Entra ID App Registration | Auth (frontend + API) | MSAL login flow |
| Azure Key Vault | ADO SP secret (future) | Accessed by API managed identity |

### Key differences from local:

| Concern | Local | Cloud |
|---------|-------|-------|
| Worker runtime | Docker containers via `DockerSandboxService` | ACA Sandboxes via `AcaSandboxService` |
| Foundry auth | API key from `.env` | Managed identity (sandbox group MI) |
| Database | SQLite file | Azure SQL |
| Frontend | Static files from API | Same (built SPA served by API) |
| Public access | Cloudflare tunnel (temp) | ACA ingress (permanent URL) |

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

## Cloud SQL (`orchestradb-v2`)

Production database: **`orchestradb-v2`** on the Aspire-provisioned SQL server in your resource group (`ORCHESTRA_AZURE_RESOURCE_GROUP`).

| Setting | Value |
|---------|--------|
| Auth | **Entra ID only** (`azureADOnlyAuthentication: true` in `infra/sql/sql.module.bicep`) — no SQL username/password |
| Public network | Enabled |
| Firewall (default) | `AllowAllAzureIps` only — Container Apps can connect; **developer laptops are blocked** |
| Container App connection | `Authentication=Active Directory Default` via managed identity (`./deploy.sh --db`) |

### Developer access from a laptop

```bash
./deploy.sh --db-access   # adds your current public IP to SQL firewall + prints connection string
az login                  # required — Entra auth, not SQL password
export ConnectionStrings__orchestradb-v2='Server=tcp:…;Encrypt=True;Authentication=Active Directory Default;Database=orchestradb-v2'
```

Example sanity query (requires `sqlcmd`):

```bash
sqlcmd -G -S sql-<hash>.database.windows.net -d orchestradb-v2 \
  -Q "SELECT Status, COUNT(*) AS Cnt FROM Tasks GROUP BY Status ORDER BY Status"
```

Remove the firewall rule when done (name printed by `--db-access`):

```bash
az sql server firewall-rule delete -g "$ORCHESTRA_AZURE_RESOURCE_GROUP" -s <sql-server> -n <rule-name>
```

**Do not** disable Entra-only auth or open `0.0.0.0/0` without an explicit security review — use per-IP rules via `--db-access` instead.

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

## Worker Image ✅ (Built & Tested)

See **ADR-08** in [decisions.md](decisions.md) for why the worker has no Dockerfile `ENTRYPOINT` and how sandboxes are started.

### Sandbox boot vs worker start

| Phase | ACA cloud | Local Docker |
|-------|-----------|--------------|
| VM / container boots | PID 1 = `tini -- sleep infinity` | `CMD sleep infinity` (or explicit command overrides) |
| Orchestrator starts worker | `aca sandbox exec … nohup entrypoint.sh` | `docker run … orchestra-worker /opt/orchestra/entrypoint.sh` |
| **Do not use** | `aca sandbox create --entrypoint` (ignored) | Dockerfile `ENTRYPOINT` (redundant; risks double-start with exec) |

Disk image is built via `deploy.sh --worker` → `aca sandboxgroup disk create --image <acr>/orchestra-worker:latest`.

### Dockerfile (current)

```dockerfile
FROM node:24-bookworm-slim
# … apt: bash git ripgrep curl jq …
# … npm global: pi-coding-agent, pi-azure-foundry …
# … /opt/orchestra: package.json, worker.mjs, emit-failure.mjs, entrypoint.sh, orca CLI …

WORKDIR /sandbox

# No ENTRYPOINT — orchestrator starts entrypoint.sh explicitly (ADR-08)
CMD ["sleep", "infinity"]
```

### entrypoint.sh (responsibilities)

1. **Single-instance lock** — exit if another entrypoint is already running (prevents concurrent git clone).
2. **Layout** — `/sandbox/repo` (git), `/sandbox/.orchestra` (scratch), `/workspace` → symlink to repo.
3. **Git** — clone trunk to staging dir, `mv` into repo, checkout `orchestra/<jobId>`.
4. **Foundry / pi** — write `~/.pi` config and agent settings.
5. **Worker** — `node /opt/orchestra/worker.mjs` (pi SDK + Service Bus).
6. **On failure** — `emit-failure.mjs` → `worker.error` on Service Bus, then exit 1 (Processor fails job + deletes sandbox).

### Provisioning flow (cloud)

```
API AcaSandboxService.ProvisionAsync
  → aca sandbox create --disk-id <orchestra-worker> --env JOB_ID=… --env REPO_URL=…
  → aca sandbox exec --id <id> -c "nohup /opt/orchestra/entrypoint.sh > /tmp/worker.log 2>&1 &"
```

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
| `AZURE_SUBSCRIPTION_ID` | Aspire / ACA env | Your Azure subscription ID (`ORCHESTRA_AZURE_SUBSCRIPTION_ID`) |
| `ACA_SANDBOX_GROUP` | Aspire / ACA env | Name of the sandbox group |
| `ACA_RESOURCE_GROUP` | Aspire / ACA env | Resource group containing sandbox group |
| `ADO_SP_CLIENT_ID` | Aspire / Key Vault ref | Service principal for ADO access |
| `ADO_SP_SECRET` | Key Vault | SP secret for ADO PAT generation |
| `ADO_ORGANIZATION_URL` | App config | Base URL for ADO REST API |
| `WORKER_IMAGE` | Aspire / ACR | Full image reference for worker Docker image |

### SPA build (optional — Azure sandbox portal link)

Set at `bun run build` time to show the **Sandbox** link on job pages:

| Variable | Description |
|----------|-------------|
| `VITE_ACA_SUBSCRIPTION_ID` | Azure subscription ID |
| `VITE_ACA_RESOURCE_GROUP` | Resource group containing the sandbox group |
| `VITE_ACA_SANDBOX_GROUP` | ACA sandbox group name |

If unset, the link is hidden (local dev default).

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
