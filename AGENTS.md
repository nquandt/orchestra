# Agent Context — Orchestra

> Canonical agent instructions. See `spec/` for architecture and [`README.md`](README.md) for orientation.

## What is this project?

Orchestra is a cloud-hosted agent orchestration platform. It runs a custom-built coding agent (`@orchestra/agent`, see `src/Orchestra.Agent/`) in Azure Container Apps Sandboxes, uses Azure AI Foundry for models, and exposes a React SPA (served from the API) for launching and observing coding agents.

**Local dashboard:** http://localhost:5013 (after `./dev.sh`)

## Project structure

```
src/Orchestra.Api/           → REST API + SPA host + PullRequestService
src/Orchestra.Processor/     → Service Bus consumer (events, job lifecycle, sandbox cleanup)
src/Orchestra.Domain/        → Models, status constants (no Azure/SQL deps)
src/Orchestra.Data/          → Dapper repos, migrations, DbConnectionFactory
src/Orchestra.Orchestration/ → JobLifecycle, sandbox/PR/reconcile services, messaging
src/Orchestra.ApiContract/   → Generated TypeScript API types (@orchestra/api-contract, ADR-14) — do not hand-edit
src/Orchestra.Web/           → React frontend (bundled into API container)
src/Orchestra.Worker/        → Sandbox worker image (thin adapter over @orchestra/harness)
src/Orchestra.Agent/         → Coding agent SDK/CLI (Azure Foundry provider, tool loop)
src/Orchestra.Harness/       → Session runtime (@orchestra/harness) — shared by Worker + local CLI
src/Orchestra.AgentClient/   → UI-agnostic client (@orchestra/agent-client) — TUI, Tauri, --remote
src/Orchestra.Cli/           → `orca` CLI + agent TUI (`/commit`, `/validate`, …)
src/Orchestra.Pipeline/      → `@orchestra/pipeline` — `.orchestra/pipeline.yaml` runner (JSR)
src/Orchestra.ServiceDefaults/ → OTEL, health checks (used by Api + Processor)
infra/main.bicep             → Unified Azure infrastructure (Bicep)
deploy.sh                    → Cloud deploy script (Bicep + images + Entra)
docker-compose.yaml + dev.sh → Local dev stack
spec/                        → Architecture specs
```

---

## Orca tooling vs Orchestra repo (dogfood)

This monorepo builds **two related things**. Keep them separate when adding features:

| Layer | What | Where | Owns repo-specific rules? |
|-------|------|-------|----------------------------|
| **Orchestra platform** | Cloud API, worker, web, SQL, sandboxes | `src/Orchestra.*` | No — platform code is generic |
| **Orca tooling** | CLI + agent TUI + pipeline runner (ships to any repo) | `src/Orchestra.Cli`, `Orchestra.Pipeline`, `Orchestra.Agent`, `Orchestra.Harness`, `Orchestra.AgentClient` | No — reads each repo's contract |
| **Orchestra repo (dogfood)** | This repository's own quality bar | `.orchestra/pipeline.yaml`, `scripts/*.sh` | **Yes** — codegen, drift gates, docker smoke, etc. |

**Orchestra dogfoods orca.** We run the same CLI and pipeline runner as external consumers; our `.orchestra/pipeline.yaml` is just one (opinionated) contract.

### Pipeline contract (generic runner, per-repo steps)

- **`orca pipeline validate`** — runs the repo's `validate` workflow steps only (never installs toolchains).
- **`orca pipeline provision`** — installs missing capabilities (dotnet, node, python) into the sandbox tools dir; worker bootstrap calls this deterministically before validation.
- **Repo-specific checks** (OpenAPI drift, Testcontainers, docker smoke) belong as **steps in `.orchestra/pipeline.yaml`**, not hardcoded in orca commands.

Orchestra dogfood example: `openapi-contract` runs `./scripts/check-api-contract.sh` inside the pipeline — not inside `/commit`.

See [`spec/pipeline-contract.md`](spec/pipeline-contract.md).

### TUI `/commit` (UX helper — not Orchestra-specific)

`/commit` streamlines local commits in `orca agent` TUI. Implementation: `src/Orchestra.Cli/src/agent-tui/commit.ts`, `tui-commands.ts`.

| Command | Behavior |
|---------|----------|
| **`/commit`** | If `.orchestra/pipeline.yaml` exists → run `validate` workflow, then `git add -A` + commit message + `git commit`. If no contract → commit only. |
| **`/commit no-validate`** | Operator escape hatch (interactive TUI only): **skip all pipeline preflight** — just stage, generate message, commit. |
| **`/commit q`** | Quick heuristic message (no LLM call for the message). |
| **`/commitf`** | `--force` / `--no-verify` on the git commit. |

**Do not** bake Orchestra-only logic (e.g. `generate-api-types.sh`, dotnet build) into `/commit`. If dogfood needs it, add a pipeline step.

Worker sandboxes **do not** tell the agent to run `/commit` or `orca pipeline validate` — toolchain provision at bootstrap and pre-push validation are platform-managed (`validation-directive.ts`).

### Audit checklist (orca vs dogfood)

When adding TUI slash commands or `orca` subcommands, ask: **does this belong in generic tooling, or in `.orchestra/pipeline.yaml` / repo scripts?**

| Surface | Runs pipeline? | Repo-specific scripts? | Verdict |
|---------|----------------|------------------------|---------|
| **`/validate`** | ✅ `validate` workflow only | ❌ | OK — generic runner |
| **`/commit`** | ✅ unless `no-validate` | ❌ (fixed: removed hardcoded `generate-api-types.sh`) | OK |
| **`/commit no-validate`** | ❌ | ❌ | OK — stage + message + commit only |
| **`orca pipeline *`** | ✅ per subcommand | ❌ | OK |
| **`orca commit`** | ❌ | ❌ | OK — manual message + git |
| **`orca git push`** | ❌ | ❌ | OK — stage + commit + push (no validate gate) |
| **`orca git pr`** | ❌ | ❌ | OK — API call; `[Orchestra]` default title is platform branding |
| **`orca agent run` / `/continue` / `/copy` …** | ❌ | ❌ | OK — session UX only |
| **Harness `validation-directive`** | Points agents at `orca pipeline validate` | ❌ | OK — no baked-in Orchestra paths |
| **Worker bootstrap / pre-push** | ✅ provision at bootstrap; pre-push validate at shutdown (after push at `agent_end`) | ❌ | OK — not agent-driven |

**Acceptable platform defaults** (not dogfood leakage): `[orchestra]` commit prefix, `DEFAULT_MODEL` / Foundry deployment, `DEFAULT_LOCAL_API_URL`, `.orchestra/` config dirs.

**Anti-pattern (fixed):** calling Orchestra-only scripts (`generate-api-types.sh`, etc.) from `/commit` instead of a pipeline step.

**Before adding preflight to a command:** prefer extending `pipeline.yaml`; use operator flags like `no-validate` only for explicit escape hatches.

---

## Deployments

**Always use `./deploy.sh` with flags.** Do not run one-off `docker build && az containerapp update` unless debugging deploy.sh itself.

### Prerequisites

```bash
cp deploy.env.example deploy.local.env   # fill in your Azure subscription / RG
az account set --subscription "$ORCHESTRA_AZURE_SUBSCRIPTION_ID"
# Requires: az, docker, aca CLI, dotnet
```

### Common commands

| Command | What it deploys |
|---------|-----------------|
| `./deploy.sh --infra` | Unified Bicep (SQL, SB, KV, ACR, Container Apps, sandbox group, RBAC) |
| `./deploy.sh --api` | API image (+ entra). SPA bundled in API image. |
| `./deploy.sh --web` | Alias for `--api` |
| `./deploy.sh --processor` | Processor image |
| `./deploy.sh --worker` | Worker image → ACR → ACA sandbox disk |
| `./deploy.sh --entra` | Entra app role for API MI (ORCA_TOKEN) |
| `./deploy.sh --db-access` | Add your public IP to SQL firewall (local debugging) |
| `./deploy.sh` | Full deploy (infra + worker + api + processor + entra) |

### Docker build flags

`deploy.sh` uses a shared `docker_build_image` helper:

- **`linux/amd64`** — required for ACA
- **`--build-arg GIT_SHA`** / **`BUILD_DATE`** — traceability + SPA cache bust
- **Worker** — always `--no-cache` (Bun/npm layers go stale)
- **API** — `--no-cache` by default (bundled SPA once served stale UI from cache)
- **Processor** — layer cache allowed unless `--no-cache` is passed

```bash
./deploy.sh --api              # recommended after API/Web changes
./deploy.sh --api --cache      # faster API build if frontend unchanged (risk stale SPA)
./deploy.sh --api --no-cache   # explicit fresh build (also affects processor if combined)
./deploy.sh --processor        # after Processor / JobLifecycle changes
./deploy.sh --worker           # after worker.mjs, entrypoint.sh, or Bun deps change
./deploy.sh --api --processor  # typical backend-only deploy
```

### What lives where

| Component | Image | Updated by | Serves |
|-----------|-------|------------|--------|
| API + Web | `orchestra-api` | `--api` / `--web` | REST, SPA, PR creation, sandbox provisioning |
| Processor | `orchestra-processor` | `--processor` | SB → SQL, job status, git metadata on Jobs row |
| Worker | `orchestra-worker` disk | `--worker` | agent sessions inside sandboxes |

The React SPA is **not** deployed separately — it is built inside `src/Orchestra.Api/Dockerfile` (`bun run build` then `dotnet publish` with `DOTNET_RUNNING_IN_CONTAINER=true`).

### Environment variables (API)

Container App env vars are defined in [`infra/main.bicep`](infra/main.bicep) / [`infra/container-apps/`](infra/container-apps/). Image deploys update the revision only — do not patch env via ad-hoc `az containerapp update`.

### When to deploy what

| You changed… | Deploy |
|--------------|--------|
| `Orchestra.Web/**` | `./deploy.sh --api` |
| `Orchestra.Api/**` | `./deploy.sh --api` |
| `Orchestra.Processor/**` | `./deploy.sh --processor` |
| `Orchestra.Domain/**`, `Orchestra.Data/**`, `Orchestra.Orchestration/**` | `./deploy.sh --api --processor` (both hosts link all three — never half-deploy shared-library changes) |
| `Orchestra.Worker/**` | `./deploy.sh --worker` |
| `Orchestra.Data/Migrations/**` | `./deploy.sh --api --processor`, API first (migrations run on API startup; the processor's new code needs the schema) |
| `infra/**` | `./deploy.sh --infra` |

---

## Local development

### Prerequisites

- .NET 10 SDK, Node.js 24+, Docker Desktop
- `cloudflared` (optional, for public tunnel): `brew install cloudflared`
- `aca` CLI (optional, for Azure sandbox testing)

### Quick start

```bash
cp .env.example .env         # optional: Foundry credentials for real agent turns
./dev.sh                     # build + up + deterministic seed (API :5013)
bash scripts/verify-local-stack.sh   # full regression — expect 42 passed, 0 failed
```

Open http://localhost:5013 (the API serves the SPA; there is no separate web service).

`./dev.sh` builds every image including the `orchestra-worker` sandbox image, brings the stack up, and
waits for `scripts/seed-local-stack.sh` to create the fixed principals — `local-owner` (owner of the
default team), `local-admin`, `local-member`, and `local-outsider`, who is deliberately on **no team**.
Authenticate as any of them with `-H "X-Local-Dev-Subject: local-owner"`.

Without `FOUNDRY_*` the whole lifecycle still runs — sandboxes provision, workers attach, events flow —
but the agent cannot complete a turn, and the regression reports those assertions as SKIP rather than
PASS. What a green run does and does not prove is the divergence register in
[`spec/openspecs/local-stack.md`](spec/openspecs/local-stack.md); read it before trusting one.

`./setup.sh` is still there for the non-Docker path (bun install + dotnet build).

### Local coding agent

Run the same harness loop as cloud sandboxes on your machine:

```bash
orca agent login                              # once: ~/.orca/azure-foundry.config.json
orca agent                                    # TTY → interactive TUI
orca agent run --prompt "list files in src"   # headless one-shot
orca agent run --autonomous --max-turns 5 --prompt-file task.md
```

See `spec/agent-tui.md`, `spec/agent-harness.md`, and `spec/agent-clients.md`.

Local agent sessions are logged under `~/.orca/sessions/<id>/` (`session.log`, `events.jsonl`, `transcript.json`).

### Development workflow

| Change | Steps |
|--------|-------|
| API/Processor code | `docker compose up -d --build api processor` |
| React frontend | Rebuild API container or use Vite hot-reload (see below) |
| Worker image | `docker compose build worker-image` (build context is the REPO ROOT — passing `src` fails) |
| Harness / AgentClient / CLI TUI | `cd src/Orchestra.Cli && bun run typecheck`; `bun test` in Harness + AgentClient |

### Tests

**Behavior catalog:** Expected behaviors are documented in [`spec/behaviors/README.md`](spec/behaviors/README.md). TUI tests focus on command dispatch and transcript effects (the TUI is a wrapper — no OpenTUI e2e). Agent/harness scenarios use `ScriptedProvider` (deterministic, no Foundry credits). Shared fixtures live under `tests/fixtures/`.

```bash
./scripts/test-ts.sh   # all Bun tests (L0 + L1 behaviors)
```

**SQL integration tests** use [Testcontainers](https://dotnet.testcontainers.org/) (`Testcontainers.MsSql`) — requires Docker. Shared fixture: `tests/Orchestra.Shared.Tests/Infrastructure/SqlServerFixture.cs` spins up SQL Server, runs DbUp migrations from `Orchestra.Data`, and exposes a connection string via `[Collection(SqlServerCollection.Name)]`.

```bash
dotnet test tests/Orchestra.Shared.Tests/Orchestra.Shared.Tests.csproj
```

**Dogfood validation (this repo):** `.orchestra/pipeline.yaml` defines Orchestra's quality bar (see **Orca tooling vs Orchestra repo** above). Locally: `./scripts/validate.sh` or `orca pipeline validate`. Sandboxes: `orca pipeline provision` at bootstrap; pre-push validate at shutdown (not a job-start blocker). **Git push runs at `agent_end` before shutdown validate** so work survives validation failure — see [`spec/sandbox-validation-architecture.md`](spec/sandbox-validation-architecture.md). Also [`spec/pipeline-contract.md`](spec/pipeline-contract.md), `spec/spikes/s07-agent-pre-push-validation.md`, and `spec/behaviors/README.md`.

**TODO:** Several repository tests still use hand-rolled **SQLite** schemas (e.g. `TaskRepositoryListTests`). Refactor these onto `SqlServerFixture` over time — one real schema via migrations is simpler to maintain than duplicating table DDL per test file.

**Hot-reload frontend:** `cd src/Orchestra.Web && bun run dev` → http://localhost:5173. Vite proxies `/api` to `http://localhost:5013`, which is where **the compose stack already publishes the API** — so if `./dev.sh` is up, that one command is the whole UI dev loop. Never `docker compose build api` to see a `.tsx` change. (Without compose, run the API yourself: `cd src/Orchestra.Api && dotnet run --urls "http://localhost:5013"`.)

### Configuration

`.env` at repo root (gitignored) for local Azure AI Foundry credentials:

```env
FOUNDRY_RESOURCE_ID=your-foundry-resource-name
FOUNDRY_PROJECT_ID=your-foundry-project-id
FOUNDRY_AUTH_TYPE=api-key
FOUNDRY_API_KEY=<your-foundry-api-key>
```

Get the key: `az cognitiveservices account keys list -n <resource-name> -g <resource-group> --query key1 -o tsv`

### Troubleshooting

| Symptom | Check |
|---------|-------|
| "No API key found" | `.env` missing or worker image needs rebuild |
| Worker exits immediately | `docker logs orchestra-worker-<jobid>` |
| Job stuck "Provisioning" | Docker running? Worker image built? Does the API container have a `docker` client (`docker compose exec api docker --version`)? It needs `INSTALL_DOCKER_CLI=true`, which compose passes and `deploy.sh` deliberately does not. |
| Sandbox starts but the agent gets 401 on every call | `Orchestra__JobToken__SigningKey` must be set and **identical** on `api` and `processor`. The Processor provisions most jobs, so it mints the tokens the API validates. |
| Worker cannot reach `api` or `servicebus-emulator` | Worker containers run on the host daemon, so they need `Sandbox__Docker__Network` to join the compose network. |
| Aspire times out | Use `./dev.sh` and check `docker compose logs api` |
| Agent says no completed tasks but Task Board shows many | Task Board loads all tasks client-side; `orca task list --status completed` uses SQL `WHERE Status = 'Completed'`. If DB rows store enum ordinals (`'5'` not `'Completed'`), the filter returns `[]`. Migration `009_status_strings.sql` fixes this; status fields are plain strings (`TaskStatuses`/`JobStatuses`), not C# enums. Deploy API after Shared changes. See ADR-10 in `spec/decisions.md`. |
| Cannot connect to cloud SQL from laptop | SQL is Entra-only + firewall blocks non-Azure IPs. Run `./deploy.sh --db-access` (requires `az login`), then use printed connection string. See `spec/infra.md`. |

---

## Debugging & operations

**Use the `orca` CLI first** when inspecting Orchestra state — jobs, tasks, events, git/PR diagnostics. Do not reach for raw `curl`, Python one-liners, or `az` queries against the API unless the CLI cannot answer the question.

**Assume `./orca` works.** Run the command from this doc or `spec/cli.md` and trust the output. Do not pre-check whether the CLI is installed, on PATH, or authenticated — do not read CLI source to confirm flags, or fall back to `curl`/SQL/`az` "just in case." Only investigate setup or command syntax when a command actually fails.

The CLI is a Bun + TypeScript (bunli) project — see [src/Orchestra.Cli/README.md](src/Orchestra.Cli/README.md).
**Locally, from the repo root, use `./orca`** (bash/git-bash) or **`./orca.cmd`** (cmd/PowerShell) — thin launchers that run the TypeScript source under Bun with no build step. In sandboxes, `orca` is already on PATH.

```bash
# From repo root (defaults ORCA_API_URL to http://localhost:5013; override for cloud)
./orca job list
./orca job status <id>
./orca job events <id>
./orca job inspect <id>    # why auto-PR did or did not run
./orca task list
# Auth (local): az login works automatically after ./deploy.sh --entra; or run ./orca login once
# Auth (sandboxes): ORCA_TOKEN is injected — never overridden by az login
```

**After the CLI**, check service logs if behavior still does not match persisted state (e.g. processor did not transition a job, auto-PR skipped):

```bash
az containerapp logs show -n processor -g "$ORCHESTRA_AZURE_RESOURCE_GROUP" --tail 100
az containerapp logs show -n api -g "$ORCHESTRA_AZURE_RESOURCE_GROUP" --tail 100
```

**If you need data the CLI cannot surface**, add an API endpoint and an `orca` subcommand (keep them in sync). Prefer extending `orca job` / `orca task` over ad-hoc scripts — see `spec/cli.md`.

---

## Key conventions

- API routes under `/api/`; SPA routes like `/jobs/{jobId}`
- Job IDs are 12-char hex strings
- PRs created via `POST /api/jobs/{id}/pr` (GitHub/ADO REST) — not compare URLs
- Git push metadata: worker emits `git.branch-pushed`; Processor should persist `WorkBranch` / `GitCommitSha` (API backfills from JobEvents if missing)
- Secrets in Key Vault / `.env` — never commit
- **Avoid C# enums for DB-backed categorical values** (status, type, mode, etc.). Use plain `string` columns with static constant classes (`TaskStatuses`, `JobStatuses`) and string union types in TypeScript. C# enums + Dapper historically persisted **ordinals** (`'5'`) instead of names (`'Completed'`), breaking SQL filters. See ADR-10 in `spec/decisions.md`.

---

## 🏗️ Data Handling: Use Structured Records, Not Text Parsing

**Principle:** When data exists in the database schema, query it directly. Do **not** parse text (prompts, descriptions, logs) to extract information.

### ❌ Anti-pattern: Text Parsing
```csharp
// BAD: Fragile, breaks if format changes
private string ExtractTaskTitle(string prompt)
{
    var parts = prompt.Split(":");
    if (parts.Length > 1)
    {
        var extracted = parts[parts.Length - 1].Trim();
        // ... more regex/string manipulation
        return extracted;
    }
}
```

### ✅ Correct Pattern: Query Structured Data
```csharp
// GOOD: Direct database query, accurate and resilient
var task = await _tasks.GetByIdAsync(job.TaskId);
var title = task?.Title; // Database record, curated by users
```

### Real Example: Job Summaries
**Before:** Tried to extract task title from `Job.Prompt` string → fragile, error-prone

**After:** Query `Task.Title` from database + count structured `JobEvent` records:
- `turn_end` events → agent iterations
- `tool_execution_end` events → files written
- `orca_task_create` events → tasks created
- `git.branch-pushed` events → commits pushed

**Result:** Clean, accurate summaries with zero text parsing
```
✓ [Part 5] Ch 18 Observability Opentelemetry: 4 turns
```

### When You Need Summary Data
1. **Already have a database table?** Query it (Repositories)
2. **Need to aggregate events?** Count/filter `JobEvent` records by `EventType`
3. **Must extract from text?** Only as a last resort, and make it explicit:
   ```csharp
   _logger.LogWarning("Falling back to text parsing (brittle): {Reason}", reason);
   ```

### Adding New Structured Data
Before adding text parsing logic, consider:
- Can we add a new DB column?
- Can we emit a structured event?
- Can we create a new domain model table?

This makes the codebase more resilient and auditable.

---

## ⚠️ Database Migrations: Proper Management

**CRITICAL RULES:**

### How DbUp Works
- Migrations are tracked in a `SchemaVersions` table (SQL Server)
- **DbUp NEVER re-executes a migration once it's marked as applied**
- Modifying an already-applied migration does NOTHING on existing databases
- The only way to "fix" a bad migration is to create a NEW migration

### ✅ Correct Migration Strategy
1. **Create NEW migration file** with next sequential number (e.g., `002_fix_thing.sql`)
2. **Write idempotent SQL** using `IF NOT EXISTS`, `IF EXISTS` checks
3. **Never modify old migrations** - they're immutable once deployed
4. **For schema breaking changes:**
   - Create v2 tables with correct schema
   - Write migration to copy data: `INSERT INTO TableV2 SELECT * FROM Table`
   - Update app code to use new table name
   - In a FUTURE release, optionally drop old table

### ❌ NEVER DO THIS
- ❌ Modify migration files after they've been deployed
- ❌ Re-run old migrations expecting them to execute - they won't
- ❌ Add columns to old migration files
- ❌ Try to undo a migration by modifying the file
- ❌ Mix schema versions without explicit v2 tables + data migration

### Clean Migration Layout
```
Migrations/
├── SqlServer/
│   ├── 001_initial.sql          # All tables, correct schema
│   ├── 002_add_feature_x.sql    # New table/columns
│   └── 003_fix_feature_y.sql    # Bug fixes via new migration
└── Sqlite/
    ├── 001_initial.sql
    ├── 002_add_feature_x.sql
    └── 003_fix_feature_y.sql
```

### Example: Adding a column safely

```sql
-- 002_add_service_bus_id.sql (NEW FILE, don't modify 001)
IF NOT EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS 
               WHERE TABLE_NAME = 'JobEvents' AND COLUMN_NAME = 'ServiceBusMessageId')
    ALTER TABLE JobEvents ADD ServiceBusMessageId NVARCHAR(128) NULL;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_JobEvents_ServiceBusId')
    CREATE UNIQUE INDEX UX_JobEvents_ServiceBusId ON JobEvents (ServiceBusMessageId)
        WHERE ServiceBusMessageId IS NOT NULL;
```

## 🔬 Verify in the running system, not only in a test

**Principle:** a test disagreeing with the product is not proof the product is wrong. Find out which
one is lying before you act on it.

This has now cost real work twice, in both directions:

- **A green test hid a broken product.** The local-stack regression reported the agent-turn assertion
  as `SKIP` because `FOUNDRY_*` was unconfigured. That was true, and it was also concealing a second,
  unrelated failure — the worker forced AMQP-over-WebSockets, which the Service Bus emulator cannot
  speak, so **no agent turn had ever run locally**. Configuring a model would not have helped. When a
  check is skipped, the stated reason is not necessarily the only thing wrong.

- **A red test condemned a working library.** A component suite asserted synchronously immediately
  after `rerender()`, against a library that commits asynchronously. It looked exactly like a
  component that never re-rendered. On that basis assistant-ui was declared broken, removed, and
  reimplemented by hand — before a browser check showed it working fine. Two genuine bugs were hiding
  behind the wrong diagnosis.

**In practice:**

- Before concluding a dependency is broken, reproduce it in the actual running product. A minimal
  reproduction that differs from the real call site can pass or fail for reasons unrelated to the bug
  (see the `memo`-comparator trap in `src/Orchestra.Web/README.md`).
- Prefer `findBy*`/`waitFor` over `getBy*` for anything asynchronous. A sync read of async state is
  the single most common way to manufacture a false negative.
- Bugs found by *running* the system still outnumber bugs found by reading it, by a wide margin. See
  the "things that will bite you" section of any handoff in `handoffs/`.

---

## Spec documents

- `spec/README.md` — document map
- `spec/events-and-git.md` — events, git branches, PR flow
- `spec/infra.md` — Aspire, Dockerfiles, cloud topology
- `spec/TODO-public-ification.md` — public repo + JSR publish checklist
- `spec/ui-navigation.md` — web route table and app shell
- `src/Orchestra.Web/README.md` — **web conventions and traps**; read before touching the portal
