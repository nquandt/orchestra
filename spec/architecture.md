# Architecture

> As-built architecture, written 2026-07. The original pre-build design (pi/RPC/WebSocket-shim era) is preserved in [archive/architecture-prebuild.md](archive/architecture-prebuild.md). Per-area detail lives in the docs linked throughout; this document is the top-level map.

## Two stacks, one seam

Orchestra is two stacks that meet at the sandbox boundary:

- **Platform (.NET / C#)** — the work-graph service: REST API, event processor, SQL state, sandbox provisioning, PR automation.
- **Agent stack (TypeScript / Bun)** — the coding agent and its runtime, layered so the same session runs locally (TUI) or in a cloud sandbox (Worker).

They communicate only through: (1) env/config injected at sandbox provisioning, (2) job events on Azure Service Bus, and (3) the `orca` CLI calling the REST API.

```
Browser ── React SPA (served by API)
               │ REST /api/*
               ▼
        Orchestra.Api ───────────────► Azure SQL (Dapper + DbUp)
          │        ▲                       ▲
          │ provision                      │ persist events / status
          ▼        │ PR create             │
   ISandboxService │              Orchestra.Processor
   (Docker local / │                       ▲
    ACA Sandbox    │                       │ job events
    cloud)         │                       │
          ▼        │              Azure Service Bus
   ┌─ Worker sandbox ─────────────────────┸─────────┐
   │  Orchestra.Worker (thin adapter)               │
   │    └─ @orchestra/harness (session runtime)     │
   │         └─ @orchestra/agent (tool loop)        │
   │              └─ Azure AI Foundry (models)      │
   │  git clone / branch / push → provider PR       │
   │  orca CLI on PATH (tasks, notes, pipeline)     │
   └────────────────────────────────────────────────┘
```

## Components

| Component | Project | Role |
|-----------|---------|------|
| API | `src/Orchestra.Api` | REST endpoints, SPA host, sandbox provisioning trigger, PR creation. Runs migrations on startup. |
| Processor | `src/Orchestra.Processor` | Service Bus consumer: job events → SQL, job/task lifecycle transitions, sandbox cleanup. Boundary vs API: [api-processor-boundary.md](api-processor-boundary.md) (ADR-11). |
| Shared | `src/Orchestra.Shared` | Domain models, Dapper repos, migrations, lifecycle/orchestration services. Split planned — ADR-13. |
| Web | `src/Orchestra.Web` | React SPA (Vite, TanStack Router), bundled into the API image. [ui-navigation.md](ui-navigation.md) |
| Worker | `src/Orchestra.Worker` | Sandbox image; thin adapter wiring harness events to Service Bus, plus repo bootstrap, git handoff, pipeline pre-push gate. |
| Agent | `src/Orchestra.Agent` | `@orchestra/agent` — model provider abstraction (Foundry + ScriptedProvider), tool loop (read/write/edit/bash/grep/glob), context compression. [agent-context.md](agent-context.md) |
| Harness | `src/Orchestra.Harness` | `@orchestra/harness` — session runtime shared by Worker and local CLI: system prompt, turn outcomes, follow-up queue, validation directives. [agent-harness.md](agent-harness.md) |
| AgentClient | `src/Orchestra.AgentClient` | `@orchestra/agent-client` — UI-agnostic local/remote session API, transcript store, resume. [agent-clients.md](agent-clients.md) |
| CLI | `src/Orchestra.Cli` | `orca` — the single tool surface for humans, agents, and CI: jobs/tasks/git/pipeline commands + interactive agent TUI. [cli.md](cli.md), [agent-tui.md](agent-tui.md) |
| Pipeline | `src/Orchestra.Pipeline` | `@orchestra/pipeline` (public, JSR) — portable `.orchestra/pipeline.yaml` validation runner shared by agents, pre-push gate, and CI. |

## Agent-stack layering (protected invariant)

```
@orchestra/agent  →  @orchestra/harness  →  @orchestra/agent-client  →  TUI / Worker / (future Tauri)
```

- **Agent** knows nothing about Orchestra (no API, no Service Bus).
- **Harness** knows nothing about UIs or transport.
- **AgentClient** makes local and remote sessions interchangeable.
- Consumers (TUI, Worker) never reach past their layer — the TUI's only door to the agent stack is AgentClient; the Worker adapts harness events to Service Bus and nothing else.

This layering is why one session runtime serves both the laptop and the cloud sandbox. Do not shortcut it.

## Data & events

- **State:** Azure SQL (SQL Server; SQLite for some local paths), accessed via Dapper repositories; schema via DbUp migrations (append-only — see AGENTS.md). Status fields are plain strings, never C# enums (ADR-10).
- **Events:** Worker emits structured job events (`turn_end`, `tool_execution_end`, `git.branch-pushed`, …) → Service Bus → Processor persists to `JobEvents` and drives job/task status. Consumers query structured records, never parse prompt/log text. [events-and-git.md](events-and-git.md)
- **Tasks:** DAG via `dependencies`/`dependencyRule`; tasks trigger jobs; PR merge gates completion (`in-review` → provider webhook/refresh). [tasks.md](tasks.md), [task-job-lifecycle.md](task-job-lifecycle.md)

## Deployment topology

- **Cloud:** single Bicep stack (`infra/main.bicep`) — SQL, Service Bus, Key Vault, ACR, Container Apps (api, processor), ACA sandbox group, RBAC. Deploys via `./deploy.sh` flags. [infra.md](infra.md), ADR-12.
- **Local:** `docker-compose.yaml` + `./dev.sh` — API on :5013, Docker-provisioned worker sandboxes (`DockerSandboxService` implements the same `ISandboxService` as ACA).
- **Auth:** Entra ID for users (MSAL SPA), `ORCA_TOKEN` injected into sandboxes for agent → API calls, Foundry via KV api-key (MI blocked by sandbox limitation — ADR-07). [security.md](security.md)

## Validation loop (dogfood)

`.orchestra/pipeline.yaml` is the single validation contract: `orca pipeline validate` locally, worker pre-push gate in sandboxes, and GitHub Actions in CI all run the same steps. Behavior expectations for the agent stack live in [behaviors/README.md](behaviors/README.md) with deterministic `ScriptedProvider` tests.
