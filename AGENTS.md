# Agent Context — Orchestra

> Canonical agent instructions. See also `HANDOFF.md` for current state and `spec/` for architecture.

## What is this project?

Orchestra is a cloud-hosted agent orchestration platform. It wraps [pi](https://pi.dev) in Azure Container Apps Sandboxes, uses Azure AI Foundry for models, and exposes a React SPA (served from the API) for launching and observing coding agents.

**Live dashboard:** https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io

## Project structure

```
src/Orchestra.AppHost/       → Aspire entry point (local dev)
src/Orchestra.Api/           → REST API + SPA host + PullRequestService
src/Orchestra.Processor/     → Service Bus consumer (events, job lifecycle, sandbox cleanup)
src/Orchestra.Shared/        → Models, Dapper repos, migrations, JobLifecycle
src/Orchestra.Web/           → React frontend (bundled into API container)
src/Orchestra.Worker/        → Sandbox worker image (pi + worker.mjs)
deploy.sh                    → **Primary cloud deploy script — use this, not ad-hoc docker/az commands**
spec/                        → Architecture specs
```

---

## Deployments

**Always use `./deploy.sh` with flags.** Do not run one-off `docker build && az containerapp update` unless debugging deploy.sh itself.

### Prerequisites

```bash
az account set --subscription 32eb45e9-dda3-45f8-9574-c6f85cafee1a
# Requires: az, azd, docker, aca CLI, dotnet
```

### Common commands

| Command | What it deploys |
|---------|-----------------|
| `./deploy.sh --api` | API container (includes React SPA + aca CLI). Also runs Entra auth step. |
| `./deploy.sh --web` | Alias for `--api` |
| `./deploy.sh --processor` | Processor container (event persistence, git metadata, sandbox cleanup) |
| `./deploy.sh --worker` | Worker image → ACR → ACA sandbox disk image |
| `./deploy.sh --infra` | Bicep (sandbox group, RBAC) + sandbox roles |
| `./deploy.sh --entra` | Entra app role for API MI (ORCA_TOKEN) |
| `./deploy.sh --app` | `azd up` (Aspire provision: SQL, SB, KV, ACR, baseline ACA apps) |
| `./deploy.sh` | Full deploy (all steps) |

### Docker build flags

`deploy.sh` uses a shared `docker_build_image` helper:

- **`linux/amd64`** — required for ACA
- **`--build-arg GIT_SHA`** / **`BUILD_DATE`** — traceability + SPA cache bust
- **Worker** — always `--no-cache` (npm layers go stale)
- **API** — `--no-cache` by default (bundled SPA once served stale UI from cache)
- **Processor** — layer cache allowed unless `--no-cache` is passed

```bash
./deploy.sh --api              # recommended after API/Web changes
./deploy.sh --api --cache      # faster API build if frontend unchanged (risk stale SPA)
./deploy.sh --api --no-cache   # explicit fresh build (also affects processor if combined)
./deploy.sh --processor        # after Processor / JobLifecycle changes
./deploy.sh --worker           # after worker.mjs, entrypoint.sh, or npm deps change
./deploy.sh --api --processor  # typical backend-only deploy
```

### What lives where

| Component | Image | Updated by | Serves |
|-----------|-------|------------|--------|
| API + Web | `orchestra-api` | `--api` / `--web` | REST, SPA, PR creation, sandbox provisioning |
| Processor | `orchestra-processor` | `--processor` | SB → SQL, job status, git metadata on Jobs row |
| Worker | `orchestra-worker` disk | `--worker` | pi sessions inside sandboxes |

The React SPA is **not** deployed separately — it is built inside `src/Orchestra.Api/Dockerfile` (`npm run build` then `dotnet publish` with `DOTNET_RUNNING_IN_CONTAINER=true`).

### Environment variables (API)

Set by `deploy.sh --api` on the `api` container app:

- `Orchestra__ApiUrl` — public API/dashboard base URL
- `Orchestra__PublicUrl` — same; used in PR descriptions to link back to `/jobs/{id}`

Aspire local/cloud defaults live in `src/Orchestra.AppHost/AppHost.cs` (`.WithEnvironment(...)`). **Do not rely on manual `az containerapp update --set-env-vars`** — `azd deploy` can wipe them; keep env vars in AppHost or deploy.sh.

### When to deploy what

| You changed… | Deploy |
|--------------|--------|
| `Orchestra.Web/**` | `./deploy.sh --api` |
| `Orchestra.Api/**` (endpoints, PullRequestService, sandbox) | `./deploy.sh --api` |
| `Orchestra.Processor/**`, `JobLifecycle.cs` | `./deploy.sh --processor` |
| `Orchestra.Worker/**` | `./deploy.sh --worker` |
| `Orchestra.Shared/Migrations/**` | `./deploy.sh --api` (migrations run on API startup) |
| `infra/custom.bicep` | `./deploy.sh --infra` |

---

## Local development

```bash
dotnet run --project src/Orchestra.AppHost   # API + Processor + emulators
cd src/Orchestra.Web && npm run build        # rebuild SPA for local API
```

---

## Debugging & operations

**Use the `orca` CLI first** when inspecting Orchestra state — jobs, tasks, events, git/PR diagnostics. Do not reach for raw `curl`, Python one-liners, or `az` queries against the API unless the CLI cannot answer the question.

```bash
# From repo root (see src/Orchestra.Cli)
export ORCA_API_URL=https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io
# Auth (local): az login works automatically after ./deploy.sh --entra; or run orca login once
# Auth (sandboxes): ORCA_TOKEN is injected — never overridden by az login
orca job list
orca job status <id>
orca job events <id>
orca job inspect <id>    # why auto-PR did or did not run
orca task list
```

**After the CLI**, check service logs if behavior still does not match persisted state (e.g. processor did not transition a job, auto-PR skipped):

```bash
az containerapp logs show -n processor -g rg-orchestra-v2 --tail 100
az containerapp logs show -n api -g rg-orchestra-v2 --tail 100
```

**If you need data the CLI cannot surface**, add an API endpoint and an `orca` subcommand (keep them in sync). Prefer extending `orca job` / `orca task` over ad-hoc scripts — see `spec/cli.md`.

---

## Key conventions

- API routes under `/api/`; SPA routes like `/jobs/{jobId}`
- Job IDs are 12-char hex strings
- PRs created via `POST /api/jobs/{id}/pr` (GitHub/ADO REST) — not compare URLs
- Git push metadata: worker emits `git.branch-pushed`; Processor should persist `WorkBranch` / `GitCommitSha` (API backfills from JobEvents if missing)
- Secrets in Key Vault / `.env` — never commit

---

## ⚠️ Database Migrations: Data Preservation Policy

**CRITICAL:** Migrations live in `src/Orchestra.Shared/Migrations/{SqlServer,Sqlite}/` and run **automatically on API startup**. Never perform destructive operations that lose job details, issue history, or audit data.

### ✅ Safe patterns
- **Add columns** — always nullable or with DEFAULT values
- **Add tables** — for new entities; backfill if needed
- **Add indexes** — improves perf, reversible
- **Rename columns** — via ADD new + backfill + migrate app code + drop old (across releases)
- **Conditional checks** — wrap all operations in `IF NOT EXISTS` / `IF EXISTS` so migrations are idempotent
- **Breaking schema changes** — create v2 tables, write migration script to transfer data, update app models/repos to use v2, then optionally drop v1 in a *separate future release*

### ❌ Forbidden
- `DROP COLUMN` — loses historical data forever
- `DROP TABLE` — loses all records (use archival table + soft-delete instead)
- `ALTER TABLE ALTER COLUMN` without dropping dependent constraints first
- `TRUNCATE` — unconditionally clears records
- Migrations that fail on any database state — always use `BEGIN TRY / END CATCH` or defensive `IF EXISTS` checks

### Migration best practices
1. **Idempotent** — safe to run multiple times (e.g., `IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE...)` before `ALTER`)
2. **Progressive** — incremental schema evolution, never destructive
3. **Testable locally** — run against SQLite first, then verify SQL Server syntax
4. **Defensive** — wrap constraint operations in try/catch; use INFORMATION_SCHEMA for reliable checks
5. **Documented** — include comments explaining why (e.g., "/* Populate root project for unscoped tasks */")

### Example: Making a nullable column NOT NULL

```sql
-- ✅ Safe: backfill, drop constraints, alter, recreate
DECLARE @Default NVARCHAR(12) = '000000000000';

-- Backfill any nulls with a sensible default
UPDATE MyTable SET MyColumn = @Default WHERE MyColumn IS NULL;

-- Drop dependent constraints
IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_MyTable_Ref')
    ALTER TABLE MyTable DROP CONSTRAINT FK_MyTable_Ref;
IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_MyTable_MyColumn')
    DROP INDEX IX_MyTable_MyColumn ON MyTable;

-- Make NOT NULL
IF EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS 
           WHERE TABLE_NAME = 'MyTable' AND COLUMN_NAME = 'MyColumn' AND IS_NULLABLE = 'YES')
    ALTER TABLE MyTable ALTER COLUMN MyColumn NVARCHAR(12) NOT NULL;

-- Recreate constraints
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_MyTable_MyColumn')
    CREATE INDEX IX_MyTable_MyColumn ON MyTable (MyColumn);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_MyTable_Ref')
    ALTER TABLE MyTable ADD CONSTRAINT FK_MyTable_Ref FOREIGN KEY (MyColumn) REFERENCES RefTable(Id);
```

## Spec documents

- `spec/README.md` — document map
- `spec/events-and-git.md` — events, git branches, PR flow
- `spec/infra.md` — Aspire, Dockerfiles, cloud topology
- `HANDOFF.md` — current state, live URLs, active issues
