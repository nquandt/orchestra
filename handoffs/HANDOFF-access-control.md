# HANDOFF — Multi-tenancy, Access Control & Agent Governance

**To:** Orchestra development team
**Date:** 2026-07-29
**Spec of record:** [`spec/openspecs/access-control.md`](../spec/openspecs/access-control.md) · **ADR:** ADR-16 in [`spec/decisions.md`](../spec/decisions.md)
**Status:** design complete, all open questions resolved, ready to implement

> Companion to [`HANDOFF-web-portal.md`](../handoffs/archive/HANDOFF-web-portal.md) (web portal agent W1–W5), which remains current for that
> workstream — its environment facts, working agreements, and gotchas 11–15 still apply and are not
> repeated here except where this work interacts with them.

---

## 1. What you are building, and why

Orchestra today has **authentication but no authorization**. A single `RequireAuthenticatedUser()` fallback policy in `Setup/AuthSetupExtensions.cs` is the entire access model. `HttpContext.User` is never read anywhere in the codebase. No table has an owner column. Every list endpoint returns the whole database.

Three consequences, ordered by severity for where the product is going:

1. **Agents are ungoverned.** Worker sandboxes share one `Orchestra.Worker` app-role token: no user claim, identical for every job, full API surface, no spend cap, no binding to the job it was issued for. Nothing in the system can answer *"may this agent open a PR?"* or *"has this agent spent its budget?"* At one operator that is tolerable. At software-factory throughput it is the primary risk in the platform.
2. **No tenancy.** The product needs a shared public host plus dedicated deployments for enterprises. There is no tenant concept in the schema, and retrofitting one after ownership columns land means a second full-schema migration.
3. **No privacy.** Any authenticated user can read any other user's session transcript and post follow-ups into their running agent.

You are fixing all three. **Read the spec before starting** — this document is the implementation plan, not a substitute for it.

### Non-negotiable invariants

These are what everything else exists to protect. If a design question comes up mid-implementation, resolve it in whichever direction preserves these.

| # | Invariant |
|---|---|
| I-1 | **Tenancy is never read from a request.** Not a header, not a path segment, not a body field. It comes from the token, always. |
| I-2 | **The tenant predicate runs in both `shared` and `dedicated` mode.** `dedicated` is not a bypass path. |
| I-3 | **An unscoped query must not compile.** `AccessScope` is a required first parameter on every repository method. |
| I-4 | **No principal can read across tenants** — including the control plane, which can create and suspend tenants but cannot read their data. |
| I-5 | **Default deny.** Agents hold only listed capabilities; human sessions default to private. |

---

## 2. Current state of the code

Read these before writing anything.

| Area | Where | State |
|---|---|---|
| Auth wiring | `src/Orchestra.Api/Setup/AuthSetupExtensions.cs` | Entra JWT validation, global fallback policy, SSE `?access_token=` fallback. **No claim is ever read.** |
| Data access | `src/Orchestra.Data/Data/` | Dapper + raw SQL, **no EF Core**. `JobRepository`, `TaskRepository`, `ProjectRepository`, `RepoRepository`, `JobEventRepository`, all registered scoped in `Program.cs`. |
| Migrations | `src/Orchestra.Data/Migrations/SqlServer/001…014_*.sql` | DbUp, embedded, run at startup. No user/owner/tenant column anywhere. |
| Domain | `src/Orchestra.Domain/Models/` | `Job`, `AgentTask`, `Project`, `Repo`, `JobEvent`. **No `User`, `Session`, or `Team` entity exists.** |
| Endpoints | `src/Orchestra.Api/Endpoints/` | Auth, Job, Session, Task, Project, Repo, Event, Log, Credential. Zero per-user filtering. |
| Sessions | `SessionEndpoints.cs` | **A session is a `Jobs` row with `SessionKind='remote'`.** Not a separate table. This surprises everyone exactly once. |
| Scheduler | `SchedulerPolicy`, ADR-15 | Event-driven; global + per-project concurrency caps; at-cap tasks re-enqueue with a Service Bus scheduled delay. |
| Usage/cost | `014_job_usage.sql`, `ModelPricing.cs` | `InputTokens`, `OutputTokens`, `CacheRead/WriteTokens`, `CostUsd` on `Jobs`. **Already exists — spend caps build on this, do not re-derive it.** |
| Provenance | `Jobs.CreatedBy`, `Tasks.CreatedBy` | Free-form strings: `"dashboard"`, `"remote-session"`, `"system:review-loop"`, `"agent:{jobId}"`. Parsed by `TaskEndpoints.ParseAgentJobId` (~line 368, five call sites). |

---

## 3. Decisions already made — do not relitigate

Each was considered and closed. Full reasoning in ADR-16 and the spec's "Resolved questions" table.

| Decision | Rationale in one line |
|---|---|
| **Multi-tenant schema, two postures** (`shared` / `dedicated`) | One codebase; enterprises get physical isolation without a fork, and the shared host continuously exercises the isolation code. |
| **One `Principals` table for users and agents** | Agents flow through identical authorization code; no parallel machine-actor path. |
| **Teams own projects; agents access by grant** | A tenant-wide audit agent is one row that covers projects which do not exist yet. |
| **`tenant`-scope agent grants restricted to `viewer`** | Largest possible blast radius from a single row. Broad writers enumerate team grants. |
| **Enforcement in repositories, not endpoints** | Processor and worker share the repositories and have no `HttpContext`; a missed endpoint check is a silent leak, a missing parameter is a compile error. |
| **Fresh baseline `001_baseline.sql`, no backfill** | All existing data is disposable test data. Last chance to make tenancy native. |
| **Actor columns replace `CreatedBy`** | Makes system-triggered work distinguishable from agent-triggered; removes string parsing. |
| **Declarative agent identities from `.orchestra/agents/*.md`** | Widening an agent's authority becomes a reviewable PR. |
| **Job-bound tokens, 1h TTL, self-renewing** | Signs the job id instead of trusting it; renewal doubles as the revocation mechanism. |
| **Governance ships before human sharing** | Blast radius outranks nosiness. |
| **Visibility defaults key on `ActorType`** | Human sessions private; agent work team-visible, because fleets must be observable. |
| **Control plane = IaC identity, no human admin** | "No account can read across tenants" is a claim worth being able to make literally. |
| **Suspension only for non-payment/abuse** | Budget breach already refuses with `429`; suspending for it punishes a control that is working. |
| **WorkOS AuthKit for the shared host** | Orchestra owns tenancy already; a broker's org model would be a second source of truth. |

---

## 4. Work breakdown

Eight phases, each independently shippable. **Phases 1–4 are the risk-reduction path** — after phase 4, no agent can exceed its authority or budget. Do not reorder 1–4.

### Phase 1 — Tenancy + identity plumbing
*No behaviour change. Everything belongs to one seed tenant.*

- `Tenants`, `Principals`, `Users` (schema authored here, delivered in phase 2's baseline).
- `ITenantIdentityResolver` + `EntraTenantIdentityResolver`. **Build the seam even though there is one implementation** — an afternoon now, a rewrite in phase 7.
- `ICurrentPrincipal` (scoped) resolving tenant + subject through it. JIT-provision `Principals` + `Users` on first sight; refresh `LastSeenAt`.
- `Tenancy:Mode` config (`shared` | `dedicated`) with `TenantId` pinning.
- `GET /api/me` → principal, tenant, teams, roles, capabilities.

**Done when:** a request resolves to a principal and tenant, `/api/me` returns them, nothing else changed, and swapping the resolver for a stub requires no change outside the resolver.

### Phase 2 — Baseline schema

- Move `001…014_*.sql` → `Migrations/SqlServer/archive/`; stop embedding them.
- Author `001_baseline.sql`: full schema with `TenantId` **leading every composite index**, plus principals, teams, grants, actor columns, `AuditEvents`, `PlatformAuditEvents`.
- Recreate the database. Seed one tenant, one team, the existing operator as `owner`.
- Keep the SQL portable-flavoured (no exotic T-SQL) for the Turso direction in `spec/openspecs/datastore-service.md`.

**Done when:** a fresh database comes up from one script and the app runs against it.
**Note:** this deliberately resets the forward-only migration chain. Sanctioned here and only here (ADR-16 §12).

### Phase 3 — Actor columns + audit log

- Write `ActorType` / `ActorId` / `TriggeredByJobId` / `Origin` on `Jobs` and `Tasks`.
- **Delete `TaskEndpoints.ParseAgentJobId` and all five call sites** (~lines 52, 68, 75, 107, 314) — read `TriggeredByJobId` instead.
- Replace `FailureFollowUpService.SystemCreatedBy` / `ReviewFollowUpService.SystemCreatedBy` with typed actor constants.
- `AuditEvents` (tenant-scoped) and `PlatformAuditEvents` (control plane): append-only, **no update or delete path in any repository**.
- Update the Task Board (`src/Orchestra.Web/src/pages/TaskBoard.tsx`) to read structured fields.

**Done when:** the review loop's follow-up reads `ActorType='system'`, `ActorId='review-loop'`; an agent-created task reads `ActorType='agent'` with `TriggeredByJobId` set; no string parsing remains.

### Phase 4 — Agent identities and governance ⭐
*The phase that de-risks factory operation. Everything after it is lower severity.*

- `AgentIdentities`, `AgentGrants` (tenant scope restricted to `viewer`), `SpendLimits` including `MaxTokensPerMinute`.
- Declarative reconciliation from `.orchestra/agents/*.md` `identity:` frontmatter — extends the existing loader in `src/Orchestra.Harness/src/agent-definitions.ts`. **Scope decides location:** `project` scope honoured only from the target repo, `team`/`tenant` scope only from the tenant's central config repo; misplaced declarations ignored with a warning. Removed declarations **disable, never delete**.
- Job-bound token minting at sandbox provision (`AcaSandboxService`), claims pinning `tenant_id` + `job_id` + `caps`. Retire `Orchestra.Worker` app-role usage for workers.
- `POST /api/jobs/{id}/token` self-renewal; 1h TTL; refused when terminal or past idle deadline; **re-resolves capabilities on every renewal**.
- Default-deny capability checks. Effective set = identity capabilities ∩ task role `allowedActions`.
- Spend/rate enforcement at job and session creation: `remaining = limit − spent − (activeJobs × EstimatedJobCostUsd)`. `429` naming the limit and reset time. Audit every breach.
- **Merge authority through a single call site** — `pr.merge` is flat in v1 and is expected to become per-path/per-diff-size later.

**Done when:** an identity without `pr.merge` gets `403` from merge while holding `pr.open`; a budget-exhausted identity gets `429`; a token minted for `job_a` is rejected against `job_b`; a capability revoked in the repo takes effect on a running job within one TTL.

### Phase 5 — `AccessScope` through the data layer

- `AccessScope(TenantId, PrincipalId?, TeamIds, Kind)` — `TenantId` non-nullable **including on `System`**.
- Add as required first parameter to every method on all five repositories.
- `ScopeSql` helper emitting predicates, always leading with `TenantId`.
- Wire `AccessScope.System(tenantId)` into `JobEventProcessor` and the scheduler **first** so nothing breaks, then user scopes.

**Done when:** removing the parameter from any repository method fails the build; `grep -r "AccessScope.System"` returns only Processor, scheduler, and migration call sites.

### Phase 6 — Endpoint authorization + session sharing — ✅ DELIVERED 2026-07-31 (see ADR-18 and HANDOFF-access-control-phase7.md)

- Permission rules per the spec's tables. **404** unreadable, **403** readable-but-forbidden, **429** capped.
- Actor-based visibility defaults; `SessionShares`; `PATCH /api/sessions/{id}` visibility.
- `collaborator` requires current project read — checked at grant **and** at use.
- **SSE endpoints authorize before the stream opens**; `/api/events/stream` filters per event.

**Done when:** the two-user session-sharing walkthrough in the spec's acceptance criteria passes end to end.

### Phase 7 — Hosting

- *Dedicated:* multi-tenant Entra registration, `dedicated` token rejection at authentication, per-tenant Bicep topology (`spec/infra.md`).
- *Shared:* WorkOS AuthKit resolver behind the phase-1 seam; control-plane surface (IaC identity via OIDC, **no route to tenant data**, cannot construct an `AccessScope`); per-tenant `SchedulerPolicy` ceiling; TPM caps; onboarding admission control at ratio **1.0**; billing-failure suspension with 7-day grace.

### Phase 8 — Web + CLI

- Web: agent admin with spend dashboards and audit views; share dialog + visibility badge in `SessionView.tsx`; team/grant management; 403/404 handling in `services/api.ts`.
- CLI: `orca team`, `orca agent identity`, `orca session share`, `orca audit`; `orca whoami` gains tenant/team/capabilities.
- Regenerate `src/Orchestra.ApiContract/api-types.ts` + `openapi/Orchestra.Api.json` (ADR-14 build-time generation).

---

## 5. Things that will bite you

Each of these has already cost someone time, or is a trap this design deliberately sets up to avoid a worse one.

- **A session is a `Jobs` row** (`SessionKind='remote'`). There is no sessions table. Visibility defaults therefore key on `ActorType`, not on row type — one blanket default is wrong for one of the two cases.
- **The Processor and worker have no `HttpContext`.** This is the entire reason `AccessScope` is a parameter rather than an injected scoped service. Do not "simplify" it into ambient state.
- **`AccessScope.System` bypasses principal checks only — never the tenant predicate.** A Processor message always belongs to a specific tenant's job; there is no tenant-less operation.
- **SSE cannot send headers.** The token arrives as `?access_token=` (handled in `OnMessageReceived`). Authorize *before* opening the stream — a 403 mid-stream is not a thing.
- **`Jobs.CreatedBy` carries parsed semantics.** `"agent:{jobId}"` is read back by `ParseAgentJobId`. Do not repurpose the column; delete it and the parser together in one change.
- **Never name a Dapper parameter `@Status`** (ADR-10). Applies to every new scoped query.
- **DbUp journals by script name**, so the consolidated baseline only works against an empty database. Do not attempt it against an existing one.
- **The OpenAPI contract is build-time generated** (ADR-14). Endpoint changes require regenerating `api-types.ts`; hand-editing drifts.
- **`orca` is the single surface** (standing rule, `spec/roadmap.md`): a new endpoint without its `orca` subcommand is incomplete.
- Gotchas 11–15 in [`HANDOFF-web-portal.md`](../handoffs/archive/HANDOFF-web-portal.md) still apply — particularly the Dockerfile `COPY` requirement when Web gains a workspace import, which phase 8 will hit.

---

## 6. Verification

Per-phase "done when" criteria are above; the spec's **Acceptance criteria** section is the authoritative list, grouped by risk (tenancy, control plane, capacity, governance, access, provenance, structural).

Existing suites to keep green (from `HANDOFF-web-portal.md` working agreements):

- `bun test` in Worker / AgentClient / Cli / Harness
- `dotnet test tests/Orchestra.Shared.Tests`
- `bun run typecheck` and `bun run bundle` in Web (the bundle step catches browser-bundle breakage)

Deploy behaviour: every push to `main` auto-deploys (`gh run list --workflow deploy-azure.yml`); spec-only pushes do not (paths filter `src/**`). Commit with `--no-gpg-sign` — GPG hangs in this repo.

Three structural checks worth automating rather than reviewing by eye:

1. Removing an `AccessScope` parameter fails the build.
2. `grep -r "AccessScope.System"` returns only Processor, scheduler, migrations.
3. No composite index on a tenant-owned table omits `TenantId` as its leading column.

---

## 7. Product calls that are not engineering's to make

Escalate rather than guess:

- **Free-tier default caps.** Spec proposes 2 concurrent / 20 jobs per day / $10 per 30 days. Plausible, not validated against pricing.
- **`EstimatedJobCostUsd` per model.** Feeds the in-flight budget subtraction; needs real job-cost distribution data.
- **Billing grace periods.** 7 days to suspend, 30 further days to delete.
- **Oversubscription ratio after launch.** Fixed at 1.0 for 30 days; loosening requires measured p95 utilization.

## 8. Deliberately deferred

Do not build these. They are named so nobody rediscovers them as "missing".

- Support impersonation — the control-plane split keeps it addable later as a scoped in-tenant principal.
- Fine-grained merge authority (per-path, per-diff-size) — but keep the single call site.
- In-sandbox tool gating — the sandbox is untrusted and egress-denied to everything but the API.
- Cross-tenant anything: search, reporting, sharing.
- A general ABAC policy engine.
- Per-field redaction — access is row-granular.

---

## 9. Glossary

| Term | Meaning |
|---|---|
| **Tenant** | Isolation boundary. `shared` deployments host many; `dedicated` pins one. |
| **Principal** | Any actor — human or agent — in a tenant. The row everything grants against. |
| **Team** | Unit of human access inside a tenant. Owns projects. |
| **Agent identity** | A persistent agent principal with capabilities, grants, and spend limits. Usually declared in a repo. |
| **Capability** | A named verb an agent may perform (`pr.open`, `task.approve`). Default deny. |
| **Grant** | Row-level access at `tenant` / `team` / `project` scope. |
| **AccessScope** | Required first parameter of every repository call; carries tenant, principal, teams. |
| **Control plane** | Tenant lifecycle surface, IaC-authenticated, with no route to tenant data. |
| **Session** | A `Jobs` row with `SessionKind='remote'`. Not a separate table. |
