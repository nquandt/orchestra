# Infrastructure

## Philosophy

- **Cloud:** unified Bicep ([`infra/main.bicep`](../infra/main.bicep)) deployed via [`deploy.sh`](../deploy.sh)
- **Local:** docker-compose ([`docker-compose.yaml`](../docker-compose.yaml)) + [`dev.sh`](../dev.sh)
- **No Aspire / azd** for deploy or local orchestration

See [`infra/README.md`](../infra/README.md) for parameters and what-if workflow.

---

## Cloud topology

Single resource group (`ORCHESTRA_AZURE_RESOURCE_GROUP`):

| Resource | Purpose |
|----------|---------|
| Azure SQL + `orchestradb-v2` | Jobs, tasks, events (Entra auth in cloud) |
| Service Bus | Queues: `job-events`, `task-events`, `job-commands` |
| Key Vault | Git credentials, secrets |
| Blob storage | Session artifacts |
| ACR | `orchestra-api`, `orchestra-processor`, `orchestra-worker` |
| ACA Environment | Hosts `api` + `processor` Container Apps |
| ACA Sandbox Group | Worker VM pool for agent jobs |
| Azure AI Foundry | Manual prerequisite (`ORCHESTRA_FOUNDRY_RESOURCE`) |

Workers are **not** long-running services — the API provisions sandboxes per job at runtime.

---

## Cloud deploy

```bash
cp deploy.env.example deploy.local.env
./deploy.sh --infra          # first-time / infra changes
./deploy.sh --api --processor --worker
./deploy.sh --entra
```

CI: [`.github/workflows/deploy-azure.yml`](../.github/workflows/deploy-azure.yml). PRs touching `infra/**` run Bicep what-if via [`.github/workflows/ci-pr.yml`](../.github/workflows/ci-pr.yml).

Details: [`spec/deploy-ci.md`](deploy-ci.md), [`AGENTS.md`](../AGENTS.md).

---

## Local dev

```bash
./setup.sh
cp .env.example .env         # FOUNDRY_* for worker agent runs
./dev.sh
```

Services: SQL Server, Service Bus emulator, Azurite, API, Processor. Workers spawn via Docker (`Sandbox__Provider=docker`).

| Service | Port |
|---------|------|
| API + SPA | http://localhost:5013 |
| SQL Server | 1433 |
| Service Bus emulator | 5672 |

**Hot-reload frontend:** `cd src/Orchestra.Api && dotnet run --urls http://localhost:5013` + `cd src/Orchestra.Web && bun run dev` (Vite proxies `/api`).

**Cloud SQL from laptop:** `./deploy.sh --db-access` (requires `az login`).

---

## Project layout

```
infra/main.bicep              ← unified stack
infra/container-apps/         ← api + processor ACA definitions
src/Orchestra.Api/            ← API + SPA host
src/Orchestra.Processor/      ← Service Bus consumer
src/Orchestra.Worker/         ← sandbox worker Dockerfile
docker-compose.yaml           ← local stack
deploy.sh                     ← cloud deploy entry point
```
