# Architecture (ARCHIVED — pre-build design, 2025)

> **⚠️ Archived 2026-07-07.** This document describes the original pre-build design (pi in RPC mode, WebSocket shim, Aspire-first local dev). The system as built replaced pi with `@orchestra/agent` running in-process under `@orchestra/harness` — no shim, no RPC. See [../architecture.md](../architecture.md) for the current architecture.

## System Overview

```
┌─────────────────────────────────────────────────────────────┐
│  Browser (Entra-authenticated user)                         │
│  Web Frontend  ──── REST / WebSocket ────►  Orchestrator    │
└─────────────────────────────────────────────────────────────┘
                                                  │
                          ┌───────────────────────┼────────────────────────┐
                          │                       │                        │
                    Azure DevOps              Azure SQL               Service Bus
                    (repo browser)           (job state)            (event stream)
                                                  │
                              ┌───────────────────┘
                              │
                     ACA Sandbox Service (aca CLI / SDK)
                              │
                    ┌─────────▼──────────┐
                    │  Worker Sandbox     │  (hardware-isolated microVM)
                    │  ┌──────────────┐  │
                    │  │ pi (RPC mode)│  │ ◄── task prompt from Orchestrator
                    │  │ + pi-azure-  │  │
                    │  │   foundry    │  │ ──► events → Service Bus → Frontend
                    │  └──────┬───────┘  │
                    │         │           │
                    │  Azure AI Foundry   │  (managed identity — no keys)
                    │  ADO clone (HTTPS)  │  (managed identity — no keys)
                    └─────────────────────┘
```

---

## Components

### 1. Web Frontend

**Purpose:** The user-facing shell. Login, repo picker, job launcher, session viewer, HITL panel.

**Technology choices (decide in ADR):**
- Option A: **Blazor Server / WASM** — natural fit for Aspire, C# full-stack
- Option B: **Next.js / React** — richer ecosystem, better streaming UX primitives

**Key screens:**
| Screen | Description |
|--------|-------------|
| Login | Entra ID (MSAL) — redirect flow |
| Dashboard | List of my jobs (running / paused / completed) |
| New Job | Pick ADO org → project → repo → branch + task description + model selector |
| Job View | Live streaming output (RPC event feed), tool execution panel, file diff preview |
| HITL Panel | Surfaced `confirm` / `select` / `input` dialogs from pi RPC UI protocol |
| Session History | Browse past sessions, fork/resume/branch |

**Realtime:** WebSocket or SSE from Orchestrator. Events map directly to pi's RPC event types (`turn_start`, `message_update`, `tool_execution_start`, etc.).

---

### 2. Orchestrator API

**Purpose:** The backend brain. Manages job lifecycle, provisions sandboxes, proxies RPC, stores state.

**Technology:** ASP.NET Core (C#) — native Aspire citizen.

**Boundary:** CRUD, auth, interactive sandbox provision, and `job-commands` (steer/HITL) live in the API. Reactive job/task/PR lifecycle side effects are owned by the Processor — API publishes triggers to `job-events` only. See [api-processor-boundary.md](api-processor-boundary.md) (ADR-11).

**Responsibilities:**
- **Auth:** Validate Entra ID tokens (JWT), authorize operations
- **ADO Integration:** Browse orgs, projects, repos, branches via Azure DevOps REST API (using delegated identity or system identity)
- **Job Management:** CRUD for jobs, persisted in Azure SQL
- **Sandbox Lifecycle:** Call ACA Sandbox REST API (or shell out to `aca` CLI) to create / snapshot / resume / delete sandboxes
- **RPC Bridge:** Open a persistent connection to the pi RPC process inside each sandbox (via `aca sandbox exec` pipe or sandbox-exposed port), proxy commands in and events out to Service Bus
- **HITL Relay:** Receive Extension UI requests from pi (`confirm`, `select`, `input`, `notify`) and push to frontend; receive user responses and forward back to pi RPC stdin
- **Session Persistence:** On pause/snapshot, download the pi session JSONL from the sandbox filesystem and store in Azure Blob

**Key API surface:**
```
POST   /jobs                     → create and queue a job
GET    /jobs/{id}                → get job + status
POST   /jobs/{id}/pause          → snapshot sandbox + suspend
POST   /jobs/{id}/resume         → resume sandbox + reconnect
DELETE /jobs/{id}                → cancel + delete sandbox
GET    /jobs/{id}/events          → SSE stream of RPC events
POST   /jobs/{id}/hitl/respond   → send HITL response back to agent
GET    /repos                    → list ADO orgs/projects/repos
GET    /models                   → list available Foundry deployments
```

---

### 3. Worker Sandbox (ACA Sandbox)

**Purpose:** The isolated execution environment where pi runs.

**Base image:** `node:24-bookworm-slim` with:
- `pi` (`@earendil-works/pi-coding-agent`) installed globally
- `pi-azure-foundry` extension installed and configured
- `git`, `ripgrep`, `curl`, standard dev tools
- Startup script: clone ADO repo → configure pi → exec `pi --mode rpc`

**Security posture:**
- **Egress: Deny default**, allow-list:
  - `*.visualstudio.com`, `dev.azure.com` (ADO HTTPS clone + API)
  - `*.services.ai.azure.com` (Foundry endpoint)
  - `*.blob.core.windows.net` (optional: session artifact storage)
  - Any additional deps declared in job spec
- **Identity:** System-assigned managed identity on the sandbox group, used for:
  - Foundry model access (pi-azure-foundry `azure-identity` auth)
  - ADO read access (via system service principal, see Security)
- **No secrets on disk.** Managed identity tokens are fetched at runtime from IMDS.

**Startup sequence:**
```bash
# 1. Configure pi-azure-foundry (reads from env, no file-based secrets needed)
# 2. Clone repo via ADO HTTPS (credential via managed identity + git credential helper)
# 3. exec: pi --mode rpc --session-dir /sessions --cwd /workspace
# 4. Orchestrator connects via aca sandbox exec / port
```

**Session artifacts:**
- Pi session JSONL stored at `/sessions/` inside the sandbox
- On pause: `aca sandbox snapshot` + Orchestrator downloads JSONL to Blob Storage
- On resume: restore from snapshot OR upload JSONL + `aca sandbox create --snapshot <name>`

---

### 4. Azure AI Foundry

**Purpose:** Model and completions provider. Replaces direct Anthropic/OpenAI API keys.

**Integration:** `pi-azure-foundry` extension auto-discovers all chat deployments in the configured Foundry project and registers them as models in pi. Auth uses `DefaultAzureCredential` → resolves to managed identity automatically when running inside a sandbox.

**Config (no secrets):**
```json
{
  "resourceId": "<foundry-resource-name>",
  "projectId": "<foundry-project-name>",
  "auth": { "type": "azure-identity" }
}
```

This config file is baked into the worker image (non-secret — just identifiers, no keys).

---

### 5. Azure DevOps

**Purpose:** Source repo provider.

**Access pattern:**
- **Frontend browsing:** Orchestrator calls ADO REST API on behalf of user (delegated access via user's Entra token, if ADO is in the same tenant) OR via system identity with read-only PAT-equivalent
- **Agent clone:** Worker sandbox uses managed identity + [Git credential manager with AAD](https://github.com/git-ecosystem/git-credential-manager) to clone without a PAT on disk

**Identity needed:** Service principal (or managed identity) with at minimum:
- `vso.code` (Code Read) scope across the relevant ADO organizations

> 🔑 **Action required:** Request system identity/service principal from Entra team with ADO read access. See [security.md](security.md).

---

### 6. Infrastructure (Aspire)

See [infra.md](infra.md) for full detail.

**Local:** Aspire AppHost starts Frontend, Orchestrator, SQL (container), Service Bus emulator, and a local Docker-based worker sandbox for testing.

**Cloud:** Aspire publish targets Azure Container Apps (Frontend + Orchestrator) + ACA Sandboxes (workers, provisioned at runtime, not at deploy time).

---

## Data Flow: Job Lifecycle

```
User submits job
  → Orchestrator creates Job record (SQL, status=Queued)
  → Orchestrator provisions ACA Sandbox (aca sandbox create ...)
  → Sandbox starts, pi RPC process boots
  → Orchestrator sends initial prompt via RPC: { type: "prompt", text: "<task>" }
  → pi begins working; RPC events flow:
       agent_start → turn_start → message_update (streaming) → tool_execution_* → turn_end
  → Orchestrator publishes events to Service Bus
  → Frontend subscribes to Service Bus / SSE endpoint, renders live output

  [HITL pause point]
  → pi emits Extension UI Request: { type: "confirm", message: "Apply these changes?" }
  → Orchestrator pushes HITL widget to frontend
  → User responds in browser
  → Orchestrator sends RPC stdin response: { type: "confirm_response", value: true }
  → pi continues

  [User pauses session]
  → Orchestrator sends RPC: abort current turn
  → Orchestrator calls: aca sandbox snapshot --id <id> --name <job-id>-pause-1
  → Orchestrator downloads session JSONL to Blob Storage
  → Job record: status=Paused, snapshotName=<job-id>-pause-1

  [User resumes session]
  → Orchestrator calls: aca sandbox create --snapshot <job-id>-pause-1
  → Reconnects RPC
  → Session resumes from exact state
```

---

## RPC Bridge Detail

Pi's RPC mode communicates over **stdin/stdout** with newline-delimited JSON.

**Options for bridging from Orchestrator to sandbox:**

| Option | Mechanism | Notes |
|--------|-----------|-------|
| **A. `aca sandbox exec` pipe** | `aca sandbox exec --id <id> -c "pi --mode rpc"` — stdout/stdin piped through aca CLI | Simplest. Limited to aca CLI availability in Orchestrator. No persistent connection. |
| **B. Exposed port** | pi wrapped in a thin HTTP/WebSocket server; port exposed via `aca sandbox port expose` | More robust. Enables reconnection. Preferred for production. |
| **C. Azure Relay / Service Bus** | Agent process has a Service Bus sender; Orchestrator sends commands via queue | Fully decoupled. Adds latency. Best for long-running async jobs. |

**MVP recommendation:** Option B — thin WebSocket shim around pi RPC inside the worker image. Orchestrator connects over the exposed sandbox port.

---

## Key Constraints & Assumptions

1. **ACA Sandboxes are in private preview** — check quota and region availability before committing.
2. **ADO system identity** — needs to be provisioned by Entra team before agent ADO access works.
3. **pi RPC mode** is the control surface — all agent interaction goes through the documented JSON protocol.
4. **Session JSONL** is the source of truth for conversation history — always persisted before snapshot.
5. **Aspire** manages local-to-cloud parity — no Kubernetes, no manual ARM/Bicep (Aspire generates it).
