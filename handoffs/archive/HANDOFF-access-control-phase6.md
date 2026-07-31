# HANDOFF — Access control, phases 6–8

**To:** whoever picks up the access-control work
**Date:** 2026-07-31
**Predecessors:** [`HANDOFF-access-control.md`](../../handoffs/HANDOFF-access-control.md) — still the plan of record for phases 6–8 · [`HANDOFF-access-control-phase5.md`](../../handoffs/archive/HANDOFF-access-control-phase5.md) — the phase-5 brief, now delivered
**Spec of record:** [`spec/openspecs/access-control.md`](../../spec/openspecs/access-control.md) · **ADRs:** ADR-16 (design), **ADR-17** (the `AccessScope` plumbing decisions phase 5 forced) in [`spec/decisions.md`](../../spec/decisions.md)
**State:** ⚠️ **DELIVERED — this brief is history.** Phase 6 shipped on 2026-07-31; the current brief is
[`HANDOFF-access-control-phase7.md`](../../handoffs/HANDOFF-access-control-phase7.md). Everything in §3 ("Things that
will bite you") still applies and is still worth reading; §4 ("Phase 6 — what to build") is done, and
what was actually built — plus the decisions it forced — is ADR-18 and the phase-7 handoff.

> Read `HANDOFF-access-control.md` first for the invariants and closed decisions, and **ADR-17 before
> writing any new repository or endpoint** — it explains the three seams you will otherwise be tempted
> to work around.

---

## 1. What exists now

`dotnet build` clean. **204/204** `Orchestra.Shared.Tests` (was 192), including Docker-backed
integration tests against the real baseline. Harness 51, CLI 70, AgentClient 28, Worker 42.
Web `typecheck` and `bundle` clean. `api-types.ts` regenerated.

| Phase | State | Where |
|---|---|---|
| 1 — tenancy + identity plumbing | **done** | `src/Orchestra.Api/Identity/` |
| 2 — baseline schema | **done** | `Migrations/SqlServer/001_baseline.sql` |
| 3 — actor columns + audit log | **done** | `ActorConstants.cs`, `AuditRepository.cs` |
| 4 — agent identities and governance | **done** | see the phase-5 handoff |
| 5 — `AccessScope` through the data layer | **done** | see below |
| 6 — endpoint authorization + session sharing | **not started** | — |
| 7–8 | not started | — |

### Phase 5 surface

- **`AccessScope`** (`Orchestra.Domain/Models/AccessScope.cs`) — `TenantId` (non-nullable, always),
  `Kind`, `PrincipalId`, `TeamIds`, `WriteTeamId`. Factories: `System`, `SystemForTeam`,
  `ForPrincipal`, and `Of(ITenantOwned)`.
- **`ScopeSql`** (`Orchestra.Data/Data/ScopeSql.cs`) — emits the tenant predicate (always leading) and
  builds the Dapper parameter set. `StampFor` writes tenancy onto an entity from the scope, so a
  caller cannot write into a tenant it is not scoped to even by setting the field.
- **`ISystemScopeFactory`** — id → tenant for background work. One narrow lookup per entity type
  returning only tenancy columns.
- **`IRequestScope`** (`Orchestra.Api/Identity/RequestScope.cs`) — the request's scope, covering both
  human principals and agent job tokens.
- **`ITenantOwned`** — implemented by `Job`, `AgentTask`, `Project`, `Repo`, `JobEvent`.
- **D-1 paid** — the transitional `TenantId`/`TeamId` column defaults are gone from the baseline.
- **`Tenants.DefaultTeamId`** — new column, so writes have a team before membership exists.

### Verified end to end, not just compiled

Against a real API process and a real SQL Server, with genuinely minted job tokens, on a database
built from the new baseline:

- two tenants, one job/event/project each; a token minted for tenant A lists **only** A's job, and
  `GET /api/jobs/{B's id}` returns **404** — not 403, so ids stay non-enumerable;
- the same holds in reverse for B, and for `/api/projects` and the global `/api/events` feed —
  tenant B's event payload never appears in A's feed;
- a cross-tenant `/api/jobs/{id}/event-log` is 404;
- both SSE endpoints return **401 before the stream opens** rather than failing mid-stream;
- unauthenticated requests are 401 throughout.

The DbUp baseline applied cleanly to an empty database (`Scripts applied: 1`) and seeded the tenant,
its default team, and the root project.

### Also verified structurally

`AccessScopeConformanceTests` asserts by reflection and against the embedded baseline SQL:
every repository method is scoped; the audit log exposes no update/delete path; a scope cannot be
built without a tenant; a *constructed* entity cannot be a scope source; no composite index on a
tenant-owned table omits `TenantId` as its leading column; no transitional tenancy default survives.

---

## 2. Debts — one paid, two outstanding, one new

| # | Debt | Where | Pay in | State |
|---|---|---|---|---|
| D-1 | Transitional `TenantId`/`TeamId` column defaults | `001_baseline.sql` | Phase 5 | **paid** |
| D-2 | `DefaultTenantId` fallback | `CurrentPrincipal.cs` | **Phase 7** | outstanding |
| D-4 | `CreatedBy` dual-write | Jobs, Tasks, sandbox services | **Phase 8** | outstanding |
| **D-5** | **`ISystemScopeFactory` exists only because messages carry no tenant** | `SystemScopeFactory.cs` | **Phase 7** | **new** |

**D-5 is the one to understand.** It is not a hack, but it is a placeholder for a better contract.
Every Service Bus message should carry its tenant, at which point the factory deletes rather than
gets refactored. It was deferred because the message-contract change spans worker, API, and
Processor, and it wants to land with the per-tenant message routing phase 7 needs anyway. Because it
is one class, phase 7 replaces it in one place — that was the point of concentrating it.

---

## 3. Things that will bite you

The predecessors' lists still apply in full. These are new.

- **`AccessScope.Of(entity)` is only safe on a *loaded* entity.** It throws on a constructed one, and
  that throw is load-bearing — it is the difference between "derive the scope you already had" and
  "invent a scope". If you find yourself wanting to set `TenantId` on a new entity so you can call
  `Of` on it, you want `ISystemScopeFactory` or the caller's scope instead.
- **`AccessScope.System` widens principal checks, never the tenant.** Before adding a call site, check
  whether the caller already holds a scope — phase 5 removed two `System` uses in the API that were
  just laziness about threading the request scope through. Exactly one remains in the request path
  (agent reconciliation) and it carries a comment justifying itself.
- **`GlobalMaxConcurrentJobs` silently changed meaning**, from a deployment-wide ceiling to a
  per-tenant one, because every count it compares against is now tenant-scoped. The value did not
  change; what it counts did. On a single-tenant deployment this is invisible. On the shared host it
  is the behaviour ADR-16 §14 wanted, arriving early.
- **A DI registration missing here fails at first use, not at build.** `ISystemScopeFactory` is
  required by `PrEventHandler`, `JobProvisioner`, `TaskSchedulerService` (Orchestration) and
  `JobEventProcessor` (Processor), and is registered in **both** `Program.cs` files. During phase 5 the
  field was added to `JobEventProcessor` without the constructor parameter — it compiled, and would
  have thrown `NullReferenceException` on the first Service Bus message. Grep for
  `readonly ISystemScopeFactory` and confirm each has a matching assignment.
- **The `JobEvents` Service Bus dedupe lookup is deliberately unscoped.** `UX_JobEvents_ServiceBusMessageId`
  is a global unique index; scoping the existence check would let a redelivered message insert a
  duplicate whenever the scope differed, turning idempotency into a hard unique-constraint error.
- **Watch OR-precedence when adding a tenant predicate.** `JobEventRepository.GetByJobIdAsync`'s
  cursor query is `(A AND B) OR C`; prefixing `TenantId = @x AND` without parenthesising the OR would
  have left branch `C` unscoped and leaked another tenant's events to anyone who guessed an event id.
  It is parenthesised now. Any future query mixing `OR` deserves the same look.
- **A pre-existing captive dependency surfaced during phase-5 verification, and is only half fixed.**
  `JobPullRequestService` was registered as a **singleton** while consuming the **scoped**
  `JobProjectService`. Development-mode scope validation refuses to build the container at all; the
  deployed app has always started because Production leaves that validator off. The API registration is
  now `AddScoped` (it is only ever resolved from endpoints, so that is what the usage already assumed).
  **`Orchestra.Processor` still registers it as a singleton** and holds it in `JobEventProcessor`, a
  singleton `BackgroundService`. Left alone deliberately: it is pre-existing, unrelated to access
  control, and not something to fold into a scoping change.

  The Processor nonetheless **starts fine in Development** — verified, not assumed. It builds its host
  with `Host.CreateApplicationBuilder`, which (unlike the API's `WebApplication.CreateBuilder`) does
  *not* turn on `ValidateOnBuild`/`ValidateScopes` in Development. So the same captive dependency is
  simply never checked there. It works today only because `DbConnectionFactory` is a singleton and the
  repositories are stateless wrappers over it; the day a repository holds per-scope state, this becomes
  a cross-request data bug with no compiler or container error to warn you. Fix it by resolving
  `JobPullRequestService` from the per-message DI scope `JobEventProcessor` already creates.

- **`ProjectRepository.GetByRepoUrlAsync` normalizes in memory**, so it now lists the tenant's
  projects and filters client-side. Fine at current cardinality; revisit if a tenant reaches thousands
  of projects.

---

## 4. Phase 6 — what to build

Per `HANDOFF-access-control.md` §4 and the spec's **Permission rules** and **Acceptance criteria**.
Phase 5 changed the starting conditions in three ways worth knowing before you plan:

1. **Scopes carry no teams yet.** `RequestScope` builds `teamIds: []` and leans on
   `Tenant.DefaultTeamId` for writes. Phase 6 owns `TeamMembers` resolution — populate `TeamIds` there
   and the team-scoped read predicates become expressible. Until then every read is tenant-wide
   *within* the caller's tenant, which is the phase-5 boundary, not the final one.
2. **The predicate helper is ready for row-level rules.** `ScopeSql` currently emits only the tenant
   predicate. Visibility (`private` / `project` / `team`), `SessionShares`, and `ProjectGrants` belong
   in the same helper so all six repositories inherit them at once — resist adding them per-repository.
3. **404-vs-403 is not implemented.** Phase 5 returns `401` for a null scope and otherwise relies on
   the tenant predicate producing "not found" naturally. The deliberate `404`-when-unreadable /
   `403`-when-forbidden distinction is phase 6's, and it needs the readability check to be separable
   from the fetch.

**Done when:** the two-user session-sharing walkthrough in the spec's acceptance criteria passes end
to end.

---

## 5. Deploying phases 1–5

Unchanged from the phase-5 handoff, plus one hard requirement:

> **The database must be recreated.** `001_baseline.sql` no longer carries the tenancy column
> defaults, and DbUp journals by script name, so the baseline applies only to a new or dropped
> database. An existing database that was created *with* the defaults keeps them — it will appear to
> work while silently absorbing any write that forgot its tenancy. Drop and recreate; all data is
> disposable test data (ADR-16 §12).

Everything else from phase 4 still applies: `./deploy.sh` provisions `job-token-signing-key` before
rolling either app, both apps fail fast without it, and rotating it invalidates every unexpired agent
token at once.

### Still not configured anywhere

- `Orchestra:Tenancy:CentralConfigRepoUrl` — unset means no team- or tenant-scope declaration is
  honoured. Safe default; **phase 7 must make it per-tenant**.
- `Orchestra:Governance:EstimatedJobCostUsd` — defaults to $0.50, deliberately conservative.
- Free-tier cap defaults (`SpendLimits` rows) — none seeded, so **no budget cap is enforced until
  someone creates limits**. The path is live and tested; it has nothing to enforce. A product call.

---

## 6. Working notes

- **Commit with `--no-gpg-sign`** — GPG hangs in this repo.
- Suites: `dotnet test tests/Orchestra.Shared.Tests`; `bun test` in Worker/AgentClient/Cli/Harness;
  `bun run typecheck` **and** `bun run bundle` in Web.
- Run `scripts/generate-api-types.sh` after any DTO change and **verify the fields actually appear**.
- `src/Orchestra.Worker/src/bootstrap/git-env.test.ts` has one failing assertion on Windows
  (backslash escaping in git config). Pre-existing, unrelated to access control, confirmed against a
  clean tree.

### On delegating this

Phase 5 was mechanical in bulk and subtle in three places — the OR-precedence leak, the missing
constructor parameter, and the two `System` scopes that should have been request scopes. All three
compiled. None would have been caught by the existing tests. If you delegate the mechanical
conversion, review those three categories by hand: predicates that mix `OR`, DI fields without
assignments, and every new `AccessScope.System` call site.

The conformance tests exist so the next person inherits the rules rather than the vigilance. Add to
them when phase 6 introduces its own structural invariants.
