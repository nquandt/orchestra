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

**Status:** ✅ Superseded by the 2026-08 update below — sandboxes now default to managed identity. S-06 is closed.

**Was:** Foundry API key stored in Azure Key Vault (`foundry-api-key`), loaded into `IConfiguration` at API startup via the KV config provider, injected as `FOUNDRY_API_KEY` env var into each sandbox at provisioning time.

**Why not managed identity:** ACA Sandboxes expose `IDENTITY_ENDPOINT` + `IDENTITY_HEADER` env vars (not the standard IMDS `169.254.169.254`). `DefaultAzureCredential` in Node.js doesn't handle this format — the token endpoint returns HTTP 500. Azure's docs claim sandbox groups support system-assigned MI for this use case.

**2026-07 update (`@orchestra/agent`):** The agent calls the Foundry **project** API (`/api/projects/{id}/deployments`), which requires `Microsoft.CognitiveServices/accounts/AIServices/deployments/read`. `Cognitive Services OpenAI User` alone does not cover that data action. Infra grants **Foundry User** (`53ca6127-db72-4b80-b1b0-d745d6d5456d`) on the Foundry account in addition to OpenAI User. `AcaSandboxService` prefers KV `foundry-api-key` when present (WorkerMiClientId no longer overrides the key path).

**2026-08 update — S-06 run, and both blockers were wrong.** Verified against a live sandbox in
`rg-orchestra-v3`. Managed identity works today; sandboxes now default to `azure-identity` and the
api-key is only a fallback.

- **The HTTP 500 no longer reproduces.** `GET $IDENTITY_ENDPOINT?resource=…&api-version=2019-08-01`
  with header `X-IDENTITY-HEADER: $IDENTITY_HEADER` returns **200**, and the token's `appid`/`oid`
  are the sandbox-group's user-assigned identity. Either the preview fixed it or `@azure/identity`
  did; nothing in this repo changed to make it work. IMDS is genuinely unreachable, so the note about
  `169.254.169.254` stands — but `DefaultAzureCredential` handles the ACA contract natively.
- **The `/deployments` failure was the token audience, not the missing data action.** A token for
  `https://cognitiveservices.azure.com` is rejected by the project API with
  `"audience is incorrect (https://ai.azure.com)"`. With `https://ai.azure.com/.default` — which
  `foundry-auth.ts` already requested — both `/deployments` **and** inference return 200 under the MI
  with the Foundry User role. So the role grant in the 2026-07 update was necessary and sufficient;
  only the preference ordering was wrong.

**Consequence:** `AcaSandboxService` now prefers `Sandbox:WorkerMiClientId` over `foundry-api-key`.
The same spike showed Service Bus works the same way, so the sandbox SAS connection string is also
gone — see ADR-07a.

---

### ADR-07a: Sandbox Service Bus over Managed Identity

**Status:** ✅ Decided (2026-08)

**Context:** A sandbox had to be handed a Service Bus **SAS connection string** because it has no
identity of its own — or so the shape of the code assumed. In practice it inherits the user-assigned
identity attached to its sandbox *group* (`infra/modules/sandbox-group.bicep`, already wired), and
that identity can acquire tokens (see ADR-07's 2026-08 update).

Handing every sandbox a namespace-wide key is the part that does not scale: the key is a standing
credential with no per-job scoping, and rotating it breaks every running job at once.

**Decision:** The worker prefers `SERVICE_BUS_NAMESPACE` + `DefaultAzureCredential` and falls back to
`SERVICE_BUS_CONNECTION`. `messaging-roles.module.bicep` grants the worker MI **Data Sender + Data
Receiver** — deliberately not Data Owner, which the app identity keeps; a sandbox publishes events and
receives steering commands, and has no reason to manage entities.

**Why the fallback stays:** the local stack runs the Service Bus **emulator**, which has no notion of
Entra identity. `UseDevelopmentEmulator=true` must keep working, so the SAS path cannot simply be
deleted.

**Failure mode to know:** with neither credential the worker logs
`Service Bus: DISABLED (stdout only)`, runs the entire turn successfully, and emits every event to
stdout — so the job sits at `Running` for ever and the portal's Send button never enables. It reads as
a UI bug and is not one.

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

---

### ADR-16: Access control — multi-tenant by default, principals + grants, governance first

**Status:** 🔵 Proposed (2026-07-29). Design: [openspecs/access-control.md](openspecs/access-control.md).

**Context:** Authentication exists; authorization does not. A global `RequireAuthenticatedUser()` fallback policy is the entire model — `HttpContext.User` is never read, no table has an owner column, and every list endpoint returns the whole database. Sessions are the sharpest human-facing case: any authenticated user can read another user's full agent transcript and post a follow-up into their running session.

The larger problem is the product direction. Orchestra is being built as a **software factory** — agents outnumbering humans, running unattended — and as a hosted platform with a shared public offering plus dedicated deployments for enterprises. Worker sandboxes today share one `Orchestra.Worker` app-role token with no user claim, no capability list, and no spend cap, so no layer can answer "may this agent open a PR?" or "has this agent spent its budget?" And there is no tenant concept in the schema at all.

**Decisions:**

1. **Multi-tenant by design, with a tenant-locked deployment posture.** `Tenancy:Mode = shared | dedicated` on one codebase: `shared` hosts many tenants, `dedicated` pins exactly one and rejects tokens resolving to any other at authentication. An enterprise gets a physical isolation boundary — separate deployment, database, Service Bus, sandbox pool — without a code fork, and the shared host is not a second-class path. Critically, `dedicated` is **not a bypass**: the tenant predicate runs in both modes, so the shared host continuously exercises the code an enterprise's isolation would otherwise depend on, while that isolation does not actually depend on it. *(Supersedes an earlier draft of this ADR that specified one org per deployment and no tenant table; retrofitting `TenantId` after ownership columns landed would have cost a second full-schema migration.)*
2. **Tenancy resolves from the identity-provider claim, never from a request.** No header, path segment, or body field carries a tenant id, which makes cross-tenant access a non-possibility rather than a validation. `TenantId` leads every scoping predicate and composite index; slug uniqueness is per tenant, never global.
3. **One `Principals` table for humans and agents.** Every membership, grant, and share keys on `PrincipalId`, so agents flow through identical authorization code rather than a parallel machine-actor path.
4. **Agent access by grant, not containment.** Agent identities hold grants at `tenant`, `team`, or `project` scope. A tenant-wide security-audit agent is one row that automatically covers projects created later; a team's own agent is one team-scope row. Agents are deliberately not children of the hierarchy they act on.
5. **Agent identities are declared in the repo and reconciled**, not created through an admin UI — extending the `.orchestra/agents/*.md` discovery model from ADR-adjacent `openspecs/agent-definitions.md`. Widening an agent's authority becomes a reviewable pull request, and "which agents may touch this repo, and with what" is a diffable fact rather than database state nobody remembers changing. Tenant-scope declarations require tenant-admin approval so a repo cannot grant itself tenant-wide reach.
6. **Enforcement in the repositories, not the endpoints.** Every Dapper read and write takes an `AccessScope` as its first parameter — an unscoped `SELECT * FROM Jobs` does not compile. `AccessScope.System` is the single named, greppable bypass of *principal* checks for the Processor and scheduler, which have no `HttpContext`; it never bypasses the tenant predicate. Endpoint policies handle verbs; the data layer handles rows.
7. **Visibility defaults key on the actor, not the row type.** Human remote sessions default to `private`; agent and system jobs default to `team`-visible. A session is just a `Jobs` row, so a single blanket default would be wrong for one of the two — and private-by-default agent transcripts would be an observability regression precisely when fleet supervision matters most.
8. **Structured actor columns.** `ActorType` / `ActorId` / `TriggeredByJobId` / `Origin` replace the free-form `CreatedBy` string and the `"agent:{jobId}"` convention parsed by `TaskEndpoints.ParseAgentJobId`, per the "structured records over text parsing" standing rule.
9. **An append-only `AuditEvents` table for authority changes** — grants, capabilities, limits, shares, cap breaches, non-human merges, tenant status. Work provenance is covered by the actor columns; this answers the different question of what a principal was *permitted* to do at a past moment, which current-state grant tables cannot. It is also the artifact an enterprise security review asks for.
10. **Job-bound agent tokens.** The shared worker credential is replaced by short-lived tokens whose subject is the agent identity and whose claims pin `tenant_id`, `job_id`, and the resolved capability set, so a sandbox can no longer assert an arbitrary `ORCA_JOB_ID`.
11. **Governance ships before human sharing.** Capability enforcement and spend caps depend only on principals and minted tokens, not on row-level scoping, so they land in phase 4 while repository scoping and session sharing follow in 5–6. The factory risk is an unattended agent's blast radius; a colleague reading a session is lower severity.
12. **Fresh baseline, no backfill.** `001…014` move to `Migrations/SqlServer/archive/` and a consolidated `001_baseline.sql` carries tenancy and ownership natively. All existing data is single-operator test data; this is the last point at which the chain can be reset without a migration that fabricates ownership.

**Rejected:**

- *One org per deployment with no tenant table* — the original shape of this ADR. Correct for a single-customer install, but it makes the shared public host impossible without a schema rewrite, and per-tenant deployment for every customer does not scale below enterprise price points.
- *Endpoint-only authorization* — the repositories are shared with the Processor and worker paths, and a missed check is a silent data leak rather than a compile error.
- *A full ABAC policy engine* — the resource graph is small and the grant tables express the hard cases directly. Revisit if per-field or conditional rules appear.
- *Admin-CRUD agent identities as the primary path* — does not survive factory scale, and puts authority changes outside code review. Retained only as a `managed` escape hatch.
- *In-sandbox tool gating* — the sandbox is untrusted and egress-denied to everything but the API, so API-side capability checks are the enforcement point that matters. Consistent with the non-goal in `openspecs/agent-definitions.md`.
- *Keeping `CreatedBy` and adding a type column alongside* — leaves the string parsing in place, which is the wart being removed.

13. **The identity provider sits behind a seam; the vendor is deferred.** All provider-specific claim handling lives in one `ITenantIdentityResolver`. Entra ships first and multi-tenant Entra covers `dedicated` deployments, which is where the first paying customers are. The shared host's self-serve signup needs a broker (organizations + enterprise SSO federation), chosen in phase 7 against a real funnel rather than guessed now — and the Entra-direct path is kept permanently, because a sovereign or air-gapped enterprise will refuse an external auth dependency and that must not be a deal lost to a vendor choice. This defers cleanly only because tenancy is never read from a request: everything downstream depends on one claim mapping, not on the issuer.
14. **The shared tier runs one sandbox pool with per-tenant caps and admission control.** ACA Sandboxes are hypervisor-isolated per sandbox, so shared-tier topology is a capacity and fairness question, not a security one. Per-tenant pools are rejected for the shared host — per-pool minimums and cold starts, a hard ceiling on tenant count, in exchange for capacity isolation obtainable more cheaply through caps. Three controls make pooling safe: a per-tenant ceiling in `SchedulerPolicy` (the existing global ceiling is what one tenant can currently eat); admission control at onboarding, since a tenant *under* its own cap can still exhaust subscription quota and fail someone else's provision; and a `MaxTokensPerMinute` cap, because shared Foundry TPM binds before sandbox quota does and a monthly dollar budget is the wrong timescale for it. The oversubscription ratio is a pricing input, not just an ops setting — start at 1.0, loosen against measured utilization.

15. **There is no human platform administrator.** Tenant lifecycle is provisioning, not administration: create, delete, and cap assignment are control-plane operations performed by the infrastructure identity (Bicep/Terraform via CI workload-identity federation), which makes tenant existence declarative and reviewable. The control-plane principal is not a `Principals` row in any tenant, cannot be constructed as an `AccessScope`, and has **no route to tenant data** — otherwise the deploy credential quietly becomes the cross-tenant super-identity the isolation story cannot have. The property this buys is worth stating to customers: no account anywhere can read across tenants. Suspension is reserved for **non-payment and abuse, not spending**: a tenant over budget is already refused with `429`, which is self-limiting, and suspending for that punishes a customer for a control working correctly. Billing failure suspends automatically after a notified 7-day grace (read-only), with hard delete 30 days later; abuse is manual break-glass. Control-plane actions go to a separate `PlatformAuditEvents` table — tenant creation has no tenant to scope to, and a tenant must not be able to alter, hide, or see platform actions taken on it. In `dedicated` mode the whole concept collapses to a single tenant seeded at deploy. Support impersonation is a non-goal; the control-plane split is what keeps it addable later as a scoped in-tenant principal rather than a widening of the control plane.

**Provisional:** `pr.merge` is a flat capability in v1. Merge authority is the one that actually gates factory autonomy — a bad merge is the only unrecoverable action — and it likely wants to be per-project, per-path, and per-diff-size. It must be evaluated through a single call site so a richer policy can replace the boolean without touching endpoints.

---

### ADR-17: `AccessScope` plumbing — how a background job learns its tenant

**Status:** 🟢 Accepted (2026-07-31). Implements ADR-16 decision 6. Phase 5 of [openspecs/access-control.md](openspecs/access-control.md).

**Context:** ADR-16 decided that enforcement lives in the repositories: every method takes an `AccessScope` first, so an unscoped query does not compile. Implementing that surfaced a problem the design did not name.

The API always knows its tenant — it comes from a validated token claim. Nothing else does. The Processor is handed a job id off a Service Bus message; the scheduler is handed a task id. Both must load the entity, loading requires a scope, and building the scope requires the tenant, which is *on the entity being loaded*. Something has to break the cycle, and the tempting options both destroy the invariant: give the Processor an unscoped read path, or let `AccessScope.System` mean "no tenant filter". Either turns the compile-time guarantee into a convention.

**Decisions:**

1. **`ISystemScopeFactory` is the one sanctioned id → tenant lookup**, with a method per entity type (`ForJobAsync`, `ForTaskAsync`, `ForProjectAsync`). Each runs a single query that selects **only tenancy columns** — never entity data — mirroring `PrincipalRepository.FindTenantIdBySubjectAsync`, which had already established that resolving an identifier you were given to a tenant is not a cross-tenant read, while returning that identifier's row would be. It is one small class, so phase 7 replaces it rather than hunting call sites. The table name is a constant chosen inside the class rather than a parameter, because it is interpolated into SQL and must never be reachable from caller input.
2. **`AccessScope.Of(entity)` derives a scope from an already-loaded entity.** This is safe by construction: loading the entity required a scope for its tenant, so re-deriving one reaches no further than the caller already did. It throws when the entity carries no tenant — a constructed entity is not a scope source — which is what stops it from degenerating into a way to conjure a scope from nothing. It does widen principal → system, which is why it is confined to platform services acting on their own behalf; it never widens the *tenant*, which is the boundary that matters.
3. **`IRequestScope` covers both kinds of API caller.** Human principals resolve through `ICurrentPrincipal`; agents present a job-bound token whose signed `tenant_id` claim `ICurrentPrincipal` deliberately ignores (treating a token subject as an IdP subject would JIT-provision a bogus user). Agent tokens are checked first, because a signed claim is a stronger statement about tenancy than the human path can make. A null scope is a **refusal**, never a fallback to an unscoped read.
4. **`PrincipalRepository` and `TenantRepository` keep raw `tenantId` parameters.** They are what *constructs* a scope, so requiring one would be circular. Both are documented as such, and the conformance test's exemption list is where that decision is recorded rather than assumed.
5. **Tenants gain a `DefaultTeamId`.** Rows are team-owned, but team *membership* does not exist until phase 6, so writes need a team from somewhere. The tenant's default team is that somewhere, and `ResolveWriteTeamId` throws rather than guessing when there is none — an un-teamed row is unreachable through team-scoped reads, so failing at the write beats creating a row nobody can see.
6. **Structural rules are tests, not review items.** Six conformance tests pin what a reviewer would otherwise re-verify on every PR: every repository method is scoped; the audit log exposes no update or delete; a scope cannot exist without a tenant; a constructed entity cannot be a scope source; no composite index on a tenant-owned table omits `TenantId` as its leading column; no transitional tenancy default survives. Each of these fails silently in production and loudly in a test.

**Consequence worth flagging:** `SchedulerOptions.GlobalMaxConcurrentJobs` is now a **per-tenant** ceiling, because every count it compares against is tenant-scoped. That is the correct reading of a concurrency cap on a shared host — one tenant must not consume another's headroom — but it means the configured number changed meaning rather than value. ADR-16 decision 14 already calls for a per-tenant ceiling in phase 7; this arrives early as a side effect, with every tenant currently getting the same configured number.

**Rejected:**

- *An ambient scoped `AccessScope` service* — would have removed the parameter from ~200 call sites, and is exactly what ADR-16 rejected: the Processor and worker share these repositories and have no `HttpContext`, so ambient state would be null precisely where it matters most.
- *Putting the tenant on every Service Bus message* — structurally the right answer, and it makes `ISystemScopeFactory` unnecessary. Deferred because it is a message-contract change across worker, API, and Processor, and it wants to land with the per-tenant message routing phase 7 needs anyway.
- *Letting `AccessScope.System` skip the tenant predicate* — the single change that would have made this phase easy and the isolation claim false.

---

### ADR-18: Row-level rules in the predicate helper, and the 404/403 seam

**Status:** 🟢 Accepted (2026-07-31). Implements ADR-16 decisions 6 and 7. Phase 6 of [openspecs/access-control.md](openspecs/access-control.md).

**Context:** ADR-17 threaded `AccessScope` through every repository, which made an unscoped query a compile error but left every read tenant-wide *within* the caller's tenant. Phase 6 had to add per-user and per-team rules on top without reopening the invariant, and three things turned out to be decisions rather than details.

**Decisions:**

1. **The row-level rules are predicate fragments in `ScopeSql`, not `WHERE` clauses in six repositories.** Visibility, `SessionShares`, `ProjectGrants`, and `AgentGrants` are emitted by `ProjectRead`/`JobRead`/`TaskRead`/`JobEventRead`/`RepoRead`, and the repositories compose them. Six hand-rolled copies of a rule this intricate would drift, and the drift is invisible until it leaks. The corollary is that a repository must never add a rule locally — the helper is the only place a rule exists.

2. **Every read predicate degenerates to the bare tenant predicate for a `System` scope.** This is what makes phase 6 a strictly additive change for the Processor, the scheduler, and the reconcilers: `System` bypasses *principal* checks and only those, exactly as ADR-16 decision 6 says. It also has a failure mode worth naming — a visibility term leaking into the `System` branch would not throw, it would make background work silently stop seeing rows it must act on, and jobs would appear to hang for no reason. Two conformance tests pin it from both sides: the `System` predicate must equal the tenant predicate, and the `Principal` predicate must *not*.

3. **Team membership is an `EXISTS` against `TeamMembers`, not an `IN` over the scope's `TeamIds`.** The scope is built once per request; a membership revoked mid-request would otherwise stay effective until the request ended. It also removes the empty-list parameter expansion entirely. `AccessScope.TeamIds` survives for the checks that do not run in SQL — write-team resolution, `GET /api/me`, endpoint role gates — which means the scope's team list is advisory and the table is authoritative. That asymmetry is deliberate and worth knowing before trusting `TeamIds` for anything that matters.

4. **404-vs-403 requires readability to be separable from the fetch**, so a small number of `GetByIdUncheckedAsync` methods exist alongside the readable reads. They are tenant-scoped — they widen principal checks, never the tenant — and exist only to let an endpoint tell "no such row" from "a row you may not read but may be permitted to act on". A row they return must never reach a caller on the strength of that call alone. `SessionAuthorization` is the single place the session rules are evaluated, so the distinction is made once rather than re-derived at each of the five session verbs.

5. **The first principal into an ownerless team becomes its owner.** ADR-16 decision 15 removed the platform administrator, which means a tenant whose default team has no owner is permanently unadministrable — nobody can manage membership or read the audit log, and no higher authority can appoint anyone. Just-in-time provisioning therefore joins the tenant's default team in the same transaction, as `owner` if the team has none and `member` otherwise. This was found by the end-to-end walkthrough, not by any unit test, which is the argument for running the walkthrough.

6. **A Development-only header authentication seam is part of the deliverable.** Every human-facing rule here is only really proven by two different people driving a running API, and two Entra tokens cannot be minted offline. `LocalDevAuthGate.ShouldEnable` requires both `Development` and an explicit configuration flag, lives in `Orchestra.Domain` so a conformance test can pin it without referencing the web application, and yields to any real bearer token. It grants no authority of its own: it supplies an identity-provider subject and everything downstream runs unchanged.

**Consequence worth flagging:** the global event feed (`GET /api/events` and its stream) is now filtered per event by job readability. Before phase 6 it was tenant-filtered only, so any tenant member watching the firehose saw every colleague's private session transcript scroll past — the feed was the way around every other rule. The filter is a correlated `EXISTS` per row; at current volumes this is not a concern, but it is the first read whose cost scales with the rules rather than with the rows.

**Rejected:**

- *Keying job visibility defaults on `SessionKind`* — a session is a `Jobs` row, so this reads naturally and is wrong: it would give a person's transcript and an agent's the same default when the two want opposite ones. Keyed on `ActorType` per ADR-16 decision 7. The C# property is nullable specifically so "unspecified" is representable; a non-null default silently disabled the rule during implementation and every human session was team-visible until a test caught it.
- *Letting a team admin manage a member's session shares* — administratively tempting, but a remote session is a person's working transcript and the authority to expose it is not an administrative one. Creator-only.
- *A `collaborator` share implying project read* — see AQ-02. It requires project read instead, checked at grant time and again at every use, because project access can be revoked after the share is issued.

---

### ADR-19: The local stack is the regression loop, and an agent's token grants read of its own job

**Status:** 🟢 Accepted (2026-07-31). Delivers [openspecs/local-stack.md](openspecs/local-stack.md). Amends ADR-18 decision 1.

**Context:** Six phases of access control were committed, unit-tested, and verified at the authorization boundary — and had never been run as a whole system. `docker-compose.yaml` had drifted for two weeks past every one of those phases, and nothing failed when it did, because nothing ran it. Standing it up surfaced two things that are decisions rather than details.

**Decisions:**

1. **The local stack is a maintained artifact with an enumerated divergence register, not a convenience.** "Works locally" means something only if the gap between local and production is written down, so the register in the spec is normative: an unlisted divergence is the spec over-promising. The register is also what makes the Azure gate specifiable rather than aspirational — the must-cover list is derived from it, not guessed. Its most important entry is the one that cannot be fixed: a stack recreated from empty on every run can **never** reproduce the deployed-database migration problem that forces a production reset.

2. **Local identity stays the Development-only header seam; debt D-6 remains phase 7's.** A containerised OIDC provider was the obvious answer and is the wrong one. Production authenticates through `AddMicrosoftIdentityWebApi`, whose issuer validation and metadata discovery are Entra-specific, so a local OIDC container becomes either a fiction (Keycloak impersonating Entra's discovery document) or a *third* Development-only authentication scheme — a second gated credential path, proving a path production does not run. It would also pre-commit the broker that ADR-16 decision 13 defers to a real funnel. The claim-mapping half is already exercised, because the header handler emits exactly the claims `EntraTenantIdentityResolver` reads. D-6 is paid when phase 7's WorkOS AuthKit resolver lets the walkthrough run against a real broker's test users.

3. **An agent's job-bound token conveys read of that one job, expressed as `AccessScope.BoundJobId` and a branch in `ScopeSql.JobRead`.** Agents hold authority through `AgentGrants` rather than team membership (ADR-16 decision 4), so an agent scope carries no teams — which left it unable to read the job it was minted for, because a human-created job defaults to `private` (decision 7) and private is creator-plus-shares. Every sandbox running `orca job status` against a human-started job got a 404.

   This is a **read of one row justified by the credential itself**: the `job_id` claim is signed by the API that minted it, so "may I read job X" was already settled at mint time, and a sandbox cannot assert an arbitrary job id (decision 10). It is null for humans and for `System` scopes, so the branch compares `Id` to `NULL` and is inert for every other caller. It lives in the predicate helper rather than in `JobEndpoints` for ADR-18 decision 1's reason — `JobEventRead` inherits it by delegation, which is exactly the drift a per-repository rule would have caused.

4. **A governance limit of `0` means "none allowed"; `NULL` means "no limit".** The columns are nullable, so `NULL` already carries "unset" and `0` is the value an operator sets to freeze a misbehaving agent without deleting its identity. Testing `is > 0` made the strictest setting the most permissive — a control that failed open exactly as it was tightened.

**Consequence worth flagging:** four bugs were found by execution, all of which compiled and passed 224 tests, and three were in code that six phases of review had already passed over. Two of them — an inert team-scoped cap and a missing predicate branch — share a failure signature: **a control that never fires looks identical to a control that is working.** Neither an exception nor a failing test can distinguish them; only an assertion that the refusal actually happened can. That is the argument for the regression script asserting refusals rather than successes wherever it can, and for `SKIP` never silently becoming `PASS`.

**Rejected:**

- *Adding a tenant header to the local-dev auth seam* so two tenants could be driven locally — it is the exact shape of the mistake ADR-16 decision 2 forbids (tenancy read from a request), and defensible only by an argument a reader would have to reconstruct. Cross-tenant isolation stays covered at the data layer, where the predicate lives, and at the Azure gate.
- *Installing the docker CLI into the deployed API and Processor images* — production uses ACA Sandboxes and has no docker socket, so this would add a container-escape tool to the deployed image for no benefit. It is a compose-only build arg, defaulted off.
- *Weakening any phase-6 rule to make the stack run.* Nothing here relaxes a rule: the identity fix declines to route to a validator that cannot succeed, and the job-binding branch grants one row on the strength of a signed claim.

---

### ADR-20: ACP is the pluggable-harness seam, and mode is enforced by tool gating

**Status:** 🟢 Accepted (2026-08-05); phase 1 (ACP over our own agent) and the agent modes delivered. Governs [openspecs/acp-harness.md](openspecs/acp-harness.md), [openspecs/agent-modes.md](openspecs/agent-modes.md), [openspecs/harness-selection.md](openspecs/harness-selection.md).

**All four decisions held in practice.** One correction to where the seam sits, and two notes, in "How the four decisions fared" below.

**Context:** Orchestra runs one agent everywhere — `@orchestra/agent` under `@orchestra/harness`, constructed by name at `Worker/src/worker.ts:89`. Two pressures arrived together. Consumers evaluating the platform want their own agent in it, which the [roadmap](roadmap.md)'s three-products framing already promises ("a work-graph platform — could orchestrate any agent"). And sessions are becoming a teaching surface for colleagues without local IDEs or agents, which needs a plan mode and a read-only question-answering mode. The two look unrelated and are not: the candidates for the first pressure already solve the second, in a standard way.

**Decisions:**

1. **The pluggable-harness seam is the Agent Client Protocol, not a CLI integration.** The obvious framing was "pick opencode or Copilot CLI and integrate it". Both already speak ACP — JSON-RPC 2.0 as NDJSON over stdio — as do Gemini CLI, Codex and others, because it is the protocol Zed and other editors drive external agents with. Integrating the protocol costs about what integrating one CLI costs and yields every agent that implements it, now and later. Choosing a CLI instead would have bought one vendor's stream format and a second integration for the second vendor.

   It also happens to supply, as protocol features rather than as things we design, the three capabilities being asked for: `session/update` carries a first-class `plan` payload, `availableModes`/`session/set_mode` carries mode switching (its canonical ids are `ask`, `architect`, `code`), and `session/request_permission` is a **client-side** method — the agent asks *us* before running a tool. That last one is the difference between a mode that is enforced and a mode that is requested in a prompt.

2. **`HarnessEvent` stays the single wire vocabulary, and an adapter may not widen it.** Everything downstream of `HarnessSink` — Service Bus, Processor, `JobEvents`, SSE, the shared event-reducer, the web transcript — is written against `HarnessEvent`, not against `AgentHarness`. So an alternate harness is a *translator*, and its whole job is ACP → `HarnessEvent`. The constraint that an adapter may not emit a type the Orca harness cannot also produce is what keeps one transcript UI serving every harness; without it the web forks per vendor, which is the cost the seam was supposed to avoid.

   Where ACP is richer, the surplus is dropped rather than smuggled through. Two new types are added for *both* harnesses (`harness.plan`, `harness.mode_changed`), not for the external one.

3. **Agent mode is enforced by tool gating, not by prompt text — and it is a new axis, not an overload of `HarnessMode`.** `loop.ts` re-reads `state.tools` on every turn, so `setTools()` is a plain mutator exactly as `setSystemPrompt()` was for ADR-era agent definitions, and a tool absent from the list is refused at dispatch (`loop.ts:173`) rather than by policy. `HarnessMode = interactive | autonomous` is about who supplies follow-ups and is orthogonal; conflating them would have made "autonomous" and "can write" the same switch, which they are not.

   This closes a gap that is live today: `RoleActions.ReadOnly` gates Orchestra API verbs — open a PR, create a task — and not the agent's tools, so the Reviewer role is read-only in name while its agent can still call `edit` and `write` on the checkout. `JobCapabilityResolver.cs:155-167` notes it was previously prompt-only. Tool gating is what makes the name true, and the Reviewer should run in `plan` mode once it exists.

4. **Harness is a free string on `Jobs`, resolved inside the sandbox; mode is a closed set, validated at the API.** `Model` is already a free string chosen at creation and resolved against whatever deployments exist, for the good reason that the API cannot know what a given worker image has installed. Harness is the same kind of fact and gets the same treatment, including failing loudly in the worker rather than being validated against a table the API would have to keep in step with an image it does not choose. Mode is a three-element set we define, so an unknown value is a 400.

**Consequence worth flagging:** an external agent's token usage does not flow through `@orchestra/agent`, so `Jobs.InputTokens` / `CostUsd` would read **0** for every ACP session unless the adapter reports usage explicitly. Spend caps are enforced by summing those columns ([limits-and-concurrency.md](limits-and-concurrency.md)) — so a governance control would not error, it would silently stop applying to exactly the sessions running someone else's agent. That is ADR-19's failure signature again: *a control that never fires looks identical to a control that is working.* Any ACP harness must either report usage or be explicitly barred from spend-capped tenants; shipping it without deciding is the failure mode.

### How the four decisions fared (2026-08-05, after building)

1. **Held.** ACP was the right seam and the protocol cost about what one CLI would have. One caveat
   for whoever writes the next adapter: **read `schema/v1/schema.json`, not the docs pages.** The
   published prose disagrees with the schema on the session-update discriminator (`sessionUpdate`,
   not `kind`), the stop-reason casing (`end_turn`, not `Completed`) and the plan-entry shape
   (`{content, priority, status}`, not `{summary, status}`). Each would have failed silently against
   a real agent.

2. **Held — and it is what makes the parity gate possible — but the seam was proposed at the wrong
   altitude.** `acp-harness.md` wanted `SessionRuntime`, extracted from `AgentHarness`'s whole public
   surface. That would have forced every adapter to re-implement the harness's multi-turn policy
   (auto-continue, deliverables, `NEEDS_HUMAN`, step limits, idle timeout, rate-limit retry), which
   no ACP agent will ever have. The seam is one layer lower — `TurnExecutor`, around the single turn
   — so the adapter speaks **`AgentEvent`**, standing exactly where `AgentSession` stood, and
   `AgentHarness` decorates as it always did. Parity is therefore an equality assertion rather than a
   judgement. `SessionRuntime` was not built.

   The "may not widen the vocabulary" constraint survived contact. The one temptation was to smuggle
   `message_end` across as `_meta` on an empty chunk; that would have made parity pass while proving
   nothing, since no other agent would send it, so the client reconstructs the message from its
   chunks instead. The **declared** divergence runs the other way: `context_*` and
   `agent.memory_snapshot` are in-process-only telemetry about `@orchestra/agent`'s own context
   window, and that list is asserted from both directions rather than waved through.

3. **Held.** Tool gating is the enforcement, and a live plan-mode session confirmed it end to end:
   the model found `write` absent, said so in prose, told the user to switch to Agent mode, and left
   the working tree byte-identical. `AgentMode` ended up defined in `Agent/src/types.ts` rather than
   in the harness, because `buildToolsForMode` is the enforcement point and the layering rule is
   Agent → Harness.

4. **Held.** The asymmetry is load-bearing and is now asserted at the API level: an unknown mode is a
   400; an unknown harness is stored verbatim and fails at the worker with the id named.

**The flagged consequence is half closed (2026-08-05, phase 2).** `usage_update` is now implemented
both sides, so `Jobs.InputTokens`/`CostUsd` are accumulated for an `orca-acp` session exactly as for
an in-process one — verified on a live session that had been reporting 0. What remains open is a
*third-party* agent: ACP's `usage_update` carries `{used, size, cost}` and **no input/output token
split**, and the Processor accumulates and prices from the split. So the split rides `_meta`, our own
agent supplies it, and an agent that sends only standard fields still leaves its token columns at 0.
Cost is the column spend caps enforce, so an agent that reports `cost` is governed correctly; one
that reports neither is not. That is phase 3's problem and it is written down rather than left to be
rediscovered.

### Decision 5 (2026-08-05): ACP is the default for worker sandboxes

**Status:** 🟢 Accepted. Amends decision 1, which deliberately left this open.

Phase 1 shipped `orca-acp` opt-in and said flipping the default was "a separate decision with its own
evidence". This is that decision.

**Why flip rather than leave it opt-in.** The alternative to ACP is an adapter per agent on the
market, or an adapter SDK consumers implement themselves — a treadmill either way. That argument
only holds if the ACP path is the one *we* rely on. A path used by nobody rots: phase 1's opt-in
`orca-acp` ran with an **empty system prompt** and reported **zero spend**, and both survived a green
parity gate. Running our own agent over the protocol every time is what keeps the client half honest,
so the agent a consumer brings walks a road we drive daily.

**Scope, deliberately narrow.** Worker sandboxes — jobs and remote sessions. The local TUI stays
in-process: a subprocess on a developer's machine is pure overhead, and in-process is also the
*reference implementation* the parity gate diffs against. Deleting it would delete the oracle, and
with it the only mechanism that caught either of the above.

**NULL was not backfilled and must not be.** A stored NULL means "this platform's default", resolved
at the worker — not `orca`. That is precisely what allowed the default to move without touching a
single historical row, including rows created before the column existed, for which nobody chose
anything. `ORCHESTRA_DEFAULT_HARNESS` pins the old behavior without a migration.

**What it cost:** five gaps, all invisible to the phase-1 gate because both sides of that gate run a
fake model that ignores the system prompt. Detailed in
[openspecs/acp-harness.md](openspecs/acp-harness.md).

**Rejected:**

- *Integrating opencode's own SDK (`@opencode-ai/sdk`) or its HTTP server directly* — it is the better-documented path for opencode alone and is a vendor lock-in dressed as convenience. The second harness would then share nothing with the first.
- *A bespoke stdout-JSONL contract per CLI, with a small parser each.* This is what the pre-`@orchestra/agent` pi era did (see [archive/](archive/)), and the reason it was replaced is that a per-vendor stream format is a per-vendor maintenance burden that breaks on the vendor's schedule.
- *Overloading `HarnessMode` with `plan`/`ask`* — see decision 3. Cheap, and it would have made a session unable to be both autonomous and planning, which is a combination [limits-and-concurrency.md](limits-and-concurrency.md)'s propose-vs-auto-run wants.
- *Making plan mode prompt-level only, keeping all tools.* The cheapest option and the one that makes the feature a lie: "plan mode cannot modify the repo" would be false, and the UI would be asserting a guarantee the runtime does not provide.
- *Dropping `bash` entirely in plan mode* rather than allowlisting it. Safer and unarguable, but it removes `git log` / `git diff` / `git show`, which is much of how an agent understands a repo before planning — a plan mode that cannot read history produces worse plans, defeating the point. The allowlist's weaker guarantee is stated plainly in [openspecs/agent-modes.md](openspecs/agent-modes.md) rather than papered over.
- *Per-user or per-customer API keys as part of "bring your own key".* In these specs BYOK means bring your own **harness**, running on the deployment's existing Foundry credential. Per-customer credentials are an access-control concern and belong with [openspecs/access-control.md](openspecs/access-control.md), not smuggled in as a side effect of adding a subprocess.
