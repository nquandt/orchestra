# Decisions & Open Questions

This document tracks architectural decision records (ADRs), open questions that need answers before building, and trade-offs we've consciously accepted.

---

## Open Questions

These must be resolved before or during Phase 1 (MVP build).

### Identity & Auth

| # | Question | Impact | Owner |
|---|---------|--------|-------|
| OQ-01 | Does ACA Sandbox system-assigned managed identity successfully resolve via IMDS for `DefaultAzureCredential`? | Blocks pi-azure-foundry in sandbox | Test in spike |
| OQ-02 | What is the correct ADO RBAC role for the system SP? (`vso.code` read, org-level vs project-level) | Blocks repo clone | Entra team + ADO admin |
| OQ-03 | Can we use delegated user tokens for ADO browsing (frontend), or must we always use the system SP? | UX: whether users see only repos they have access to | Auth design |
| OQ-04 | Is Git Credential Manager viable with managed identity for ADO HTTPS clone? | Could eliminate short-lived PAT injection | Spike |

### ACA Sandboxes

| # | Question | Impact | Owner |
|---|---------|--------|-------|
| OQ-05 | What is the current availability and quota for ACA Sandboxes in our target region? | Could block entire infrastructure approach | Azure team |
| OQ-06 | What is the max port exposure latency for `aca sandbox port expose`? | Affects job start time SLA | Spike |
| OQ-07 | Can a sandbox be resumed after snapshot without re-running the entrypoint? (i.e., does snapshot preserve the pi RPC process?) | Core to pause/resume UX | Test in spike |
| OQ-08 | What is the sandbox cold-start time from `aca sandbox create` to RPC-ready? | Job start UX | Spike |

### pi / RPC (⚫ superseded — pi was replaced by `@orchestra/agent`; these questions are moot)

| # | Question | Impact | Owner |
|---|---------|--------|-------|
| OQ-09 | Does the WebSocket shim approach introduce any buffering issues with pi's stdout? (pi writes line-delimited JSON — should be safe) | RPC reliability | Spike |
| OQ-10 | How does pi-azure-foundry get installed in the worker image? What is the exact npm package name? | Worker Dockerfile | Check repo |
| OQ-11 | Can pi's session JSONL be safely downloaded mid-session (while pi is still running) for backup? | Pause-without-full-snapshot | Test |

### Frontend

| # | Question | Impact | Owner |
|---|---------|--------|-------|
| OQ-12 | ~~Blazor vs Next.js?~~ → **Decided:** React SPA (Vite) + ASP.NET Core API | ✅ Resolved | ADR-01 |
| OQ-13 | Does Aspire support Vite SPA via `AddNpmApp`? | Local dev experience | Verify in spike |

---

## ADRs (Architectural Decision Records)

### ADR-01: Frontend Technology

**Status:** ✅ Decided

**Decision:** **React SPA (Vite) + ASP.NET Core API.** .NET backend gives first-class Azure SDK support for ACA Sandbox API, ADO REST, Service Bus, and native Aspire integration. React SPA gives rich streaming UX and ecosystem. Frontend added to Aspire via `AddNpmApp`.

---

### ADR-02: RPC Bridge Pattern

**Status:** ⚫ Superseded (2026) — pi/RPC was replaced by `@orchestra/agent` running in-process under `@orchestra/harness`; there is no shim or RPC bridge. Kept for history. See [archive/architecture-prebuild.md](archive/architecture-prebuild.md).

Original decision — **B. WebSocket shim**

**Decision:** WebSocket shim in worker image. Shared secret handshake for auth.

Options considered:
- A. `aca sandbox exec` pipe — not persistent
- B. WebSocket shim — reconnectable, ~30 lines ✅
- C. Service Bus relay — too heavy for MVP

**Risk:** Exposed port. Mitigate with shared secret injected at sandbox start.

---

### ADR-03: Session Persistence Strategy

**Status:** ✅ Decided — **C. Volume mount**

**Decision:** `AzureBlob` volume mount at `/sessions` in the sandbox group for cloud. JSONL writes go directly to Blob. Local dev uses Docker bind mount. Falls back to per-turn sync if volume mount has issues.

---

### ADR-04: Job Queue / Orchestration

**Status:** ✅ Decided

**Decision:** Direct provisioning for MVP. Add Service Bus queue + background worker in V2.

---

### ADR-05: Aspire Publish Target

**Status:** ✅ Decided

**Decision:** ACA for both Orchestrator and Frontend. Subscription and resource group are configured per deployment (`deploy.local.env` — see `deploy.env.example`).

### ADR-06: Data Access — Dapper + DbUp over EF Core

**Status:** ✅ Decided (pending implementation)

**Decision:** Replace EF Core with **Dapper** for SQL access and **DbUp** for schema migrations.

**Rationale:**
- Dapper gives explicit control over SQL, better performance, no magic
- DbUp provides simple, versioned migration scripts (plain SQL files) — easier to review and reason about than EF migrations
- EF Core's change tracking and LINQ translation add complexity we don't need for this workload
- Current EF Core usage is thin (basic CRUD) — migration cost is low

**Implementation plan:**
1. Add `Dapper` and `DbUp` NuGet packages to `Orchestra.Shared`
2. Create `migrations/` folder with numbered SQL scripts (`001_initial.sql`, etc.)
3. Run DbUp on startup (same as current `EnsureCreatedAsync` pattern)
4. Replace `OrchestraDb` DbContext with a `IDbConnectionFactory` that returns `SqlConnection` / `SqliteConnection`
5. Write repository classes with raw SQL via Dapper
6. Remove EF Core packages

---


| Trade-off | Rationale |
|-----------|-----------|
| No multi-tenancy in MVP | Simplifies auth, data model, and sandbox isolation dramatically |
| Personal PAT for ADO clone in MVP | Defer system identity work; get the flow working first, harden auth later |
| Synchronous sandbox provisioning | Acceptable latency at single-user scale; queue added in V2 |
| Worker image is monolithic | Simplifies build; splitting layers (base + pi + extensions) is a V2 optimization |
| No custom egress per job in MVP | Hardcoded allow-list is safe and sufficient for MVP use cases |

---

## Spike Tasks (Before Build)

These are small, time-boxed experiments to resolve blocking questions.

| Spike | Goal | Blocking question |
|-------|------|-------------------|
| S-01: ACA Sandbox + pi | Boot pi in a sandbox, connect via `aca sandbox exec`, verify RPC works | OQ-07, OQ-08 |
| S-02: pi-azure-foundry + MI | Confirm `DefaultAzureCredential` resolves MI inside a sandbox; pi can call Foundry | OQ-01 |
| S-03: ADO clone in sandbox | Confirm git clone via personal PAT injected at start | OQ-02, OQ-04 |
| S-04: WebSocket shim | Implement shim, expose port, connect from outside sandbox, verify RPC round-trip | OQ-06, OQ-09 |
| S-05: Snapshot + resume | Snapshot running sandbox, resume it, confirm pi RPC process is still alive | OQ-07 |

---

### ADR-07: Foundry Auth in ACA Sandboxes

**Status:** ✅ Decided (workaround in place)

**Current:** Foundry API key stored in Azure Key Vault (`foundry-api-key`), loaded into `IConfiguration` at API startup via the KV config provider, injected as `FOUNDRY_API_KEY` env var into each sandbox at provisioning time.

**Why not managed identity:** ACA Sandboxes expose `IDENTITY_ENDPOINT` + `IDENTITY_HEADER` env vars (not the standard IMDS `169.254.169.254`). `DefaultAzureCredential` in Node.js doesn't handle this format — the token endpoint returns HTTP 500. Azure's docs claim sandbox groups support system-assigned MI for this use case.

**2026-07 update (`@orchestra/agent`):** The agent calls the Foundry **project** API (`/api/projects/{id}/deployments`), which requires `Microsoft.CognitiveServices/accounts/AIServices/deployments/read`. `Cognitive Services OpenAI User` alone does not cover that data action. Infra grants **Foundry User** (`53ca6127-db72-4b80-b1b0-d745d6d5456d`) on the Foundry account in addition to OpenAI User. `AcaSandboxService` prefers KV `foundry-api-key` when present (WorkerMiClientId no longer overrides the key path).

**Future spike (S-06):** Investigate if the 500 is a role assignment propagation issue, a sandbox group config issue, or a genuine preview limitation. If fixed and Foundry User RBAC is verified, consider defaulting sandboxes to `azure-identity` and removing key injection.

---

### ADR-08: Sandbox Worker Startup (Explicit Exec, No Baked Entrypoint)

**Status:** ✅ Decided

**Context:** Each job gets a dedicated ACA sandbox VM. The worker must clone git, configure pi, and run `worker.mjs`. There are three places startup *could* be defined: the worker **Dockerfile `ENTRYPOINT`**, **`aca sandbox create --entrypoint`**, and **`aca sandbox exec`** after create.

**Findings (spike + production dogfood):**

| Mechanism | Behavior |
|-----------|----------|
| `aca sandbox create --entrypoint …` | **Ignored.** Sandbox PID 1 is `tini -- sleep infinity`. Flag exists in CLI help but does not run the script. Removed from `AcaSandboxService` in commit `a7d21da`. |
| Dockerfile `ENTRYPOINT` | **Not run at ACA boot** (same `sleep infinity` init). When combined with `sandbox exec`, risks **double entrypoint** → concurrent `git clone` → `shallow.lock` failures. |
| `aca sandbox exec … entrypoint.sh` | **Reliable.** Only mechanism that actually starts the worker in cloud. |
| `docker run … orchestra-worker /opt/orchestra/entrypoint.sh` | **Local dev equivalent** in `DockerSandboxService`. |

**Decision:**

1. **Worker Dockerfile** — no `ENTRYPOINT`. Default `CMD ["sleep", "infinity"]` to match ACA idle boot. Scripts live at `/opt/orchestra/entrypoint.sh`.
2. **Cloud** — `AcaSandboxService` calls `aca sandbox create` (env vars only), then `aca sandbox exec -c "nohup /opt/orchestra/entrypoint.sh …"`.
3. **Local** — `DockerSandboxService` passes `/opt/orchestra/entrypoint.sh` as the container command on `docker run`.
4. **Do not re-add** `--entrypoint` on `aca sandbox create` unless a future spike proves ACA honors it.
5. **`entrypoint.sh` guards** — single-instance lock (`mkdir` lock dir) + clone-to-staging-then-`mv` to avoid git races if exec is ever duplicated.
6. **Startup failures** — `emit-failure.mjs` publishes `worker.error` to Service Bus before bash exits so Processor marks job Failed and deletes the sandbox (clone failures are no longer silent).

**Options considered:**

- A. Dockerfile `ENTRYPOINT` only — fails on ACA (never auto-runs).
- B. `--entrypoint` on create — ignored by ACA.
- C. Create + exec only ✅ — one explicit start path per environment.
- D. `sandbox.yaml` manifest with process command — possible V2 simplification; not evaluated yet.

**Implementation:** `src/Orchestra.Worker/Dockerfile`, `entrypoint.sh`, `emit-failure.mjs`, `AcaSandboxService.cs`, `DockerSandboxService.cs`. See also [archive/worker-sdk.md](archive/worker-sdk.md) and [infra.md](infra.md).

---

### ADR-10: Dapper task status filter — never name a query param `@Status`

**Status:** ✅ Fixed (2026-07)

**Context:** Agents use `orca task list --status completed` inside sandboxes. The Task Board shows completed tasks, but the CLI/API filter returned `[]`.

**Root cause:** `Tasks.Status` and `Jobs.Status` were stored as **enum ordinals** (`'0'`–`'7'`) in SQL, not PascalCase names. Dapper's enum type handler parsed those on read (so the API looked fine), but `WHERE Status = 'Completed'` matched nothing.

**Fix (2026-07):**

1. Migration `009_status_strings.sql` converts legacy numeric values to PascalCase names.
2. `AgentTask.Status` and `Job.Status` are plain `string` — use `TaskStatuses` / `JobStatuses` constants.
3. Removed Dapper enum type handlers for status fields.
4. `TaskStatuses.Normalize()` / `JobStatuses.Normalize()` handle legacy numeric reads until migration runs.

**Do not reintroduce** C# enums for DB-backed status columns — they caused ordinal persistence and filter mismatches.

---

### ADR-11: API ↔ Processor boundary (triggers vs side effects)

**Status:** 📋 Spec — see [api-processor-boundary.md](api-processor-boundary.md)

**Context:** API and Processor both touch jobs, tasks, sandboxes, and PRs. Duplicate paths (cancel, manual PR, reconcile) cause inconsistent outcomes — e.g. tasks stuck `InReview` when API lazy refresh fails while worker events flow through Processor normally.

**Decision:**

1. **API publishes triggers; Processor owns reactive side effects** — job terminal → task sync, PR poll/merge, sandbox cleanup on completion, auto-PR follow-up.
2. **Direct API paths are allowed for:** CRUD, auth, human task overrides, interactive sandbox provision (`POST /jobs`, `POST /tasks/{id}/run`), and live worker commands (`job-commands`).
3. **Service Bus is not the interactive job queue** — API writes SQL + provisions sandbox; workers publish `job-events`; Processor consumes. SB carries events and commands, not “dequeue this job” for MVP.
4. **Phased alignment:** P0 fix API SB publisher for `pr.status-check`; P1 unify PR create follow-up; P2 cancel via `job.cancelled` event; P3 scheduler provision via Processor; P4 webhooks + stale PR scheduler.

**Options considered:**

- A. API does all lifecycle inline — fewer moving parts, duplicate logic, inconsistent task state ❌
- B. Everything through Processor including interactive provision — consistent but adds latency to Run ❌
- C. Split: direct for interactive + CRUD; Processor for consequences; API publishes triggers ✅

**Implementation:** [api-processor-boundary.md](api-processor-boundary.md) gaps G-01–G-08 and phases P0–P4.

---

### ADR-09: Task ↔ Job lifecycle (planned)

**Status:** 📋 Spec — see [task-job-lifecycle.md](task-job-lifecycle.md)

**Decisions:**

1. **One active job per task** — retries are sequential; no parallel sandboxes on the same task.
2. **PR merge completes task-linked work** — `pr.created` → `InReview`; `pr.merged` (events pipeline) → `Completed`. See [task-job-lifecycle.md](task-job-lifecycle.md) ADR-TJ-02.
3. **Job terminal status drives linked task status** — via Processor when `Job.TaskId` is set (`auto-continue` → task completed; `wait-for-human` → task waiting for approval).
4. **Agents create tasks, not jobs** — scheduler + human **Run** provision jobs; prevents cap bypass.

**Next implementation step:** P1 — `POST /api/tasks/{id}/run` + Processor `TaskLifecycle.OnJobTerminal`.

---

### ADR-12: Bicep-first deploy + docker-compose local dev

**Status:** ✅ Decided (2026-03)

**Context:** Cloud deploy split across Aspire/azd, hand-maintained `custom.bicep`, and `deploy.sh` env patching. Local dev depended on AppHost. CI could not bootstrap infra (`azd up` required gitignored `.azure/` state).

**Decision:**

1. **Cloud:** single RG-scoped Bicep stack ([`infra/main.bicep`](../infra/main.bicep)) — SQL, Service Bus, KV, Storage, ACR, ACA apps, sandbox group, RBAC. Deploy via `./deploy.sh --infra`.
2. **Images / ops outside Bicep:** `deploy.sh --api|--processor|--worker` (Docker + ACR), sandbox disk (`aca` CLI), Entra Graph (`--entra`).
3. **Local:** [`docker-compose.yaml`](../docker-compose.yaml) + [`dev.sh`](../dev.sh) — no AppHost / azd for dev or deploy.
4. **CI:** full bootstrap from Actions; PRs touching `infra/**` must pass `az deployment group what-if`.

**Rejected:** Terraform rewrite (existing Bicep modules); keeping Aspire for cloud provision (blocked CI bootstrap).

**Implementation:** [`infra/README.md`](../infra/README.md), [`spec/infra.md`](infra.md), [`spec/deploy-ci.md`](deploy-ci.md).

---

### ADR-13: Split `Orchestra.Shared` into Domain / Data / Orchestration (planned)

**Status:** ✅ Implemented 2026-07-07 (both parts). Project split done (`Orchestra.Shared` removed; `tests/Orchestra.Shared.Tests` keeps its historical name — referenced by the pipeline contract). Hosts modularized: API endpoints in `src/Orchestra.Api/Endpoints/` + `Setup/` extensions, Processor handlers in `src/Orchestra.Processor/Handlers/`. Layering rules enforced by `ArchitectureConformanceTests`.

**Context:** `Orchestra.Shared` holds three distinct concerns: domain models + status constants, data access (Dapper repos, DbUp migrations), and ~15 orchestration services (`JobLifecycle`, `TaskLifecycle`, `AcaSandboxService`, `PullRequestService`, `JobReconcileService`, …). "Shared" as a name invites everything in; both hosts (`Api`, `Processor`) are thin `Program.cs` shells (1,100 / 540 lines) over it. The upcoming scheduler / roles / limits work lands exactly in the orchestration layer, so the grab-bag will only grow.

**Decision:** Split along change-frequency lines:

1. **`Orchestra.Domain`** — models, status constant classes, event type names. Stable; no Azure or SQL dependencies.
2. **`Orchestra.Data`** — Dapper repositories, `DbConnectionFactory`, migrations. Depends on Domain only.
3. **`Orchestra.Orchestration`** — lifecycles, sandbox services, PR services, reconcile/summarizer services. Depends on Domain + Data.

Also modularize the host entrypoints: extract API endpoint groups into per-resource modules (`Jobs`, `Tasks`, `Projects`, `Events`, `Pr`) and Processor message handlers into per-event handler classes, so `Program.cs` is registration + wiring only.

**Rules once split:** Domain never references Azure SDKs; Data never references Service Bus; new services default to Orchestration, not a new "shared" bucket. Do the mechanical move in one PR with no behavior changes.

---

### ADR-14: Generated TypeScript API contract

**Status:** 🟢 Implemented (2026-07). `Orchestra.Api` exposes a build-time OpenAPI document; `scripts/generate-api-types.sh` turns it into `src/Orchestra.ApiContract/api-types.ts` (`@orchestra/api-contract`), adopted by `Orchestra.Web/src/services/api.ts`; `.orchestra/pipeline.yaml`'s `validate` workflow fails on drift. `Cli`/`Worker` adoption not yet done — only `Web` consumes the contract so far.

**Context:** Job/Task/Event/Project shapes are hand-duplicated between the C# API and its TypeScript consumers (`Orchestra.Cli/src/types.ts`, `Orchestra.Web/src/services/api.ts`, parts of `Orchestra.Worker`). With agents writing code against the API, silent contract drift is the largest cross-stack scaling risk (see ADR-10 for a drift bug this already caused once at the SQL layer).

**Decision:** The API exposes an OpenAPI document (ASP.NET Core built-in OpenAPI support); a generation step emits a single TypeScript types package (e.g. `src/Orchestra.ApiContract/` or a generated file checked into each consumer) that `Cli`, `Web`, and `Worker` import instead of hand-written types. Regeneration is wired into the pipeline contract (`.orchestra/pipeline.yaml`) so a stale generated file fails validation — same enforcement path as the pre-push gate.

**Non-goals:** generating clients/fetch wrappers (types only, keep `lib/api.ts` hand-written); versioned API compatibility guarantees (single-deployment system).

---

### ADR-15: Event-driven task scheduler (no polling loop)

**Status:** 🟢 Implemented (2026-07-10).

**Context:** The roadmap's keystone feature is a scheduler that turns `Ready` tasks into provisioned jobs. The original design in `spec/tasks.md` sketched a continuous polling loop in the Processor. Meanwhile the infra moved to scale-to-zero: API and Processor scale on KEDA rules (HTTP / Service Bus `job-events` queue depth) and SQL is serverless with auto-pause. A polling `BackgroundService` would hold the Processor (and the database) permanently warm, defeating that work.

**Decision:** The scheduler is a **message handler, not a loop**. Every transition that makes a task schedulable publishes a `task.schedule` message to the existing `job-events` queue (which already wakes a scaled-to-zero Processor via KEDA):

- task created directly in `Ready` with `mode: auto-continue` (API)
- dependents unlocked by an upstream completion or PR merge (`TaskLifecycle.UnlockDependentsAsync`)
- human approval (`POST /api/tasks/{id}/approve` — schedules regardless of mode, since approval *is* the human gate)

The Processor's `task.schedule` handler (`TaskSchedulerService`) re-validates eligibility and enforces concurrency caps (`SchedulerPolicy`: global + per-project active-job ceilings, config section `Scheduler`, defaults 20/5). At cap, the message is **re-enqueued with a Service Bus scheduled delay** (default 60s) instead of blocking — event-driven retry with no timer. Provisioning goes through `JobProvisioner` (Orchestration), shared by the API's fire-and-forget path and the scheduler.

Recovery: `POST /api/tasks/schedule-sweep` / `orca task sweep` re-publishes `task.schedule` for all `Ready` auto-continue tasks (lost messages, scheduler outage).

**Deliberately not auto-scheduled:** tasks moved to `Ready` by manual `PATCH`, tasks un-Readied by job cancellation, `wait-for-human` tasks without approval, and unscoped (root-project) tasks.

**Rejected:** polling `BackgroundService` (defeats scale-to-zero); a dedicated `task-events` queue (new infra + KEDA rule for no isolation benefit yet).
