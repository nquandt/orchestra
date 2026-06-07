# Agent Context — Orchestra

> **See [AGENTS.md](AGENTS.md)** for the canonical agent guide (including deployment). This file is kept for backward compatibility.

## What is this project?

Orchestra is a cloud-native agent orchestration platform. It wraps [pi](https://pi.dev) (a coding agent harness) in Docker containers/Azure Container Apps Sandboxes, uses Azure AI Foundry for model access, and exposes a web UI for launching, observing, and collaborating with coding agents.

## Key architectural decisions

- **React SPA + ASP.NET Core API** — SPA built with Vite, served as static files from the API. No separate frontend server in production.
- **pi in RPC mode** inside Docker containers — controlled via a WebSocket shim (`src/Orchestra.Worker/shim.js`)
- **Azure AI Foundry** for models — locally via API key (`.env`), in Azure via managed identity
- **SQLite** for local dev, targeting Azure SQL for production
- **Aspire AppHost** orchestrates all services — `dotnet run --project src/Orchestra.AppHost` is the single entry point
- **Cloudflare Quick Tunnel** for temporary public access during development

## Project structure

```
src/Orchestra.AppHost/       → Aspire entry point (start everything)
src/Orchestra.Api/           → REST API + SPA host (port 5013)
src/Orchestra.Processor/     → Background service (scheduler, event processing)
src/Orchestra.Shared/        → Domain models (Job, AgentTask, Project), DbContext
src/Orchestra.Web/           → React frontend (build output served by API)
src/Orchestra.Worker/        → Docker image for pi agent sandboxes
spec/                        → Project specifications (architecture, MVP, roles, events, security)
spikes/                      → Completed spike experiments
```

## Important files

| File | Purpose |
|------|---------|
| `src/Orchestra.Api/Program.cs` | All API endpoints, service registration, SPA serving |
| `src/Orchestra.Api/Services/DockerSandboxService.cs` | Provisions worker Docker containers |
| `src/Orchestra.Api/Services/RpcBridgeService.cs` | WebSocket client → pi RPC bridge, event broadcasting |
| `src/Orchestra.Worker/Dockerfile` | Worker image definition |
| `src/Orchestra.Worker/entrypoint.sh` | Clone repo, configure pi-azure-foundry, start shim |
| `src/Orchestra.Worker/shim.js` | WebSocket server wrapping pi stdin/stdout |
| `src/Orchestra.Shared/Models/` | Job.cs, AgentTask.cs, Project.cs |
| `src/Orchestra.Shared/Data/OrchestraDb.cs` | EF Core DbContext |
| `.env` | Local Foundry credentials (gitignored) |
| `TODO.md` | Active development checklist |
| `DEVELOPMENT.md` | How to run, build, and deploy locally |

## How the system works (data flow)

1. User submits a job via `POST /api/jobs` (repo URL + prompt)
2. API creates a Job record (SQLite), spawns a Docker container (`orchestra-worker`)
3. Container: clones repo → configures pi-azure-foundry → starts WebSocket shim
4. API connects to shim via WebSocket, sends the prompt as an RPC command
5. pi processes the prompt using Azure Foundry models, streams events back
6. API broadcasts events to subscribers via Channels
7. Frontend subscribes to `GET /api/jobs/{id}/events` (SSE) for real-time output
8. When pi finishes (`agent_end` event), API marks job as Completed and deletes container

## Development commands

See **[AGENTS.md — Deployments](AGENTS.md#deployments)** for cloud deploy (`./deploy.sh` flags). Quick reference:

```bash
# Start everything locally (API + Processor via Aspire)
dotnet run --project src/Orchestra.AppHost

# Rebuild React frontend after changes
cd src/Orchestra.Web && npm run build

# Cloud deploy (always use deploy.sh — never ad-hoc docker + az containerapp update)
./deploy.sh --api        # API + SPA
./deploy.sh --processor  # event processor
./deploy.sh --worker     # sandbox worker disk image
./deploy.sh --api --processor   # common backend deploy
```

Legacy flags (`--infra-only`, `--worker-only`, `--app-only`) do not exist — use `--infra`, `--worker`, `--app`.

## Azure configuration

- **Subscription:** `32eb45e9-dda3-45f8-9574-c6f85cafee1a`
- **Foundry resource:** `alwaysonaiiirla6dym62tk` (in `alwayson-rg`)
- **Foundry project:** `alwaysonproj`
- **Models available:** gpt-5.4-nano-1, Kimi-K2.6-1, DeepSeek-V4-Flash
- **Sandbox group (for ACA testing):** `sandbox-group-c240` in `rg-c240` (centralus)
- **Sandbox MI principal:** `74cf6140-03a8-405d-bf53-0a2eaa4c6334` (has Foundry RBAC)

## Conventions

- All API routes under `/api/` — the root `/` serves the SPA
- Job IDs are 12-char hex strings (truncated GUIDs)
- Enums serialize as strings in JSON (e.g., `"Running"` not `2`)
- Worker containers named `orchestra-worker-{jobId}`
- Worker shim authenticates via `?secret=<SHIM_SECRET>` query param
- `.env` at repo root for local secrets (never committed)

## Spec documents (read before major changes)

- `spec/README.md` — overview and document map
- `spec/architecture.md` — system components and data flows
- `spec/mvp.md` — MVP scope and user stories
- `spec/tasks.md` — self-orchestrating task system design
- `spec/roles.md` — agent roles (PO, Architect, Engineer, Reviewer)
- `spec/events-and-git.md` — EDA design and git branching strategy
- `spec/security.md` — identity model, egress, secrets
- `spec/infra.md` — Aspire setup, Dockerfiles, cloud deploy plan

## What's NOT done yet (see TODO.md)

**Phase 8 — Cloud Deployment (current focus):**
- Dedicated Azure resource group + Foundry resource + ACA sandbox group
- `AcaSandboxService` (swap Docker for ACA sandboxes)
- Worker image pushed to Azure Container Registry
- Aspire publish to ACA
- Azure SQL for production
- Entra ID auth

**Phase 9 — Polish:**
- Pause/resume (snapshot sandbox)
- ADO repo browser
- Task system / scheduler in Processor
- Role-based agent execution
