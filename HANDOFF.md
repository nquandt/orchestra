# HANDOFF — Orchestra, current state and the road to feature-complete

**Date:** 2026-07-31
**Status:** access control phases 1–5 shipped; **8 commits on `main`, none pushed** — deliberately, see §5
**Read this first.** It is the front door. The specialised handoffs below stay authoritative for their own workstreams.

| Handoff | Covers |
|---|---|
| [`HANDOFF-access-control-phase6.md`](HANDOFF-access-control-phase6.md) | **Current** access-control brief — what phases 1–5 built, what phase 6 inherits, the traps |
| [`HANDOFF-access-control.md`](HANDOFF-access-control.md) | Plan of record for phases 6–8: invariants, closed decisions, product calls |
| [`HANDOFF-access-control-phase4.md`](HANDOFF-access-control-phase4.md) · [`-phase5.md`](HANDOFF-access-control-phase5.md) | Historical phase briefs, delivered |
| [`HANDOFF-web-portal.md`](HANDOFF-web-portal.md) | Web portal agent W1–W5 (shipped 2026-07-15) — environment facts and gotchas 11–15 still apply |

**Specs of record:** [`spec/README.md`](spec/README.md) is the document map · [`spec/roadmap.md`](spec/roadmap.md) is the sequencing · [`spec/decisions.md`](spec/decisions.md) holds the ADRs (ADR-16 access control, **ADR-17** `AccessScope` plumbing).

---

## 1. Where the system actually is

Orchestra is **built and iterating**: the platform, agent stack, CLI, and web portal are implemented and were deployed and verified live as of 2026-07-15. Since then, five phases of access control have landed locally and have not been deployed.

Framing that still governs every boundary decision (roadmap.md): Orchestra is **three products that must stay separable** — a coding agent (`@orchestra/agent` + harness), a work-graph platform (API/Processor/tasks), and a tool (`orca`) that composes them.

### Green as of this handoff

- `dotnet build Orchestra.slnx` clean.
- **204/204** `Orchestra.Shared.Tests`, including Docker-backed integration tests against the real baseline.
- Harness 51, CLI 70, AgentClient 28, Worker 42 — **one pre-existing failure** in `src/Orchestra.Worker/src/bootstrap/git-env.test.ts` (Windows backslash escaping in git config). Confirmed against a clean tree; not caused by recent work; worth fixing but not blocking.
- Web `bun run typecheck` and `bun run bundle` clean. `api-types.ts` regenerated and committed.
- API verified running against a fresh SQL Server: baseline applies (`Scripts applied: 1`), DI graph validates, cross-tenant isolation holds end to end (details in the phase-6 handoff §1).

### What "access control phases 1–5" means in practice

Every repository read and write now takes an `AccessScope` first — an unscoped query does not compile. Two tenants on one database genuinely cannot see each other: verified with real minted job tokens, cross-tenant reads returning **404** (not 403, so ids stay non-enumerable), and the global event feed filtered per tenant.

What is **not** yet true: per-user and per-team permission rules *within* a tenant. Every member of a tenant still sees everything in that tenant. That is phase 6, and it is the gap between "multi-tenant" and "multi-user".

---

## 2. What is left to be feature-complete

Ordered by what I would actually do next, with reasoning. This is a recommendation, not a decree — §6 has the prompt for picking it up.

### Tier 1 — finish what is half-built

Half-finished access control is worse than either end of it: the data layer pays the full cost of scoping while users get none of the benefit.

1. **Access control phase 6 — endpoint authorization + session sharing.** The last piece that makes the platform genuinely multi-user: team membership resolution, visibility defaults keyed on actor type, `SessionShares`, `PATCH /api/sessions/{id}` visibility, and the deliberate 404-unreadable / 403-forbidden / 429-capped conventions. **Done when** the two-user session-sharing walkthrough in the spec's acceptance criteria passes end to end. Full brief: `HANDOFF-access-control-phase6.md` §4.

2. **Access control phase 8 — web + CLI surfaces.** Phases 1–6 are invisible without this. Web: agent admin with spend dashboards and audit views, share dialog and visibility badge in `SessionView.tsx`, team/grant management, 403/404 handling in `services/api.ts`. CLI: `orca team`, `orca agent identity`, `orca session share`, `orca audit`, and `orca whoami` gaining tenant/teams/capabilities. **The standing rule from roadmap.md is that `orca` is the single surface — a new endpoint without its `orca` subcommand is incomplete**, so phase 6 and phase 8's CLI half want to land close together.

   Phase 8 also carries **debt D-4**: retire the `CreatedBy` dual-write. The worker reads it as `JOB_CREATED_BY` to detect continuation jobs (`Orchestra.Worker/src/config.ts`), so the column and that worker contract must change in lockstep.

### Tier 2 — real gaps in the factory loop

These are the things a human running the factory actually feels.

3. **Notifications (`WaitingHuman` → browser/push).** Without them a human has to poll the board to discover that an agent is blocked on them. This is the single biggest UX gap in the human-in-the-loop story, which `vision.md` calls a first-class citizen. Future-work section of `spec/openspecs/web-portal-agent.md`.

4. **Agent-side `add_repo` tool.** The one deferred W5 item: a harness tool that lists the registry and requests an add, gated by a project/session `allowAgentRepoAdd` flag (default off). Rides the existing `addRepoToSession` worker path — additive.

5. **Multi-repo autonomous jobs.** The worker and PR plumbing already support the manifest (W4 built it for sessions); jobs have not been wired to it. Also the per-URL credential helper, which lifts the one-credential-per-session constraint. `spec/openspecs/projects-and-repos.md`.

6. **File explorer / diff review in the web portal.** Also future-work in `web-portal-agent.md`.

### Tier 3 — deliberately deferred, not feature work

- **Access control phase 7 — hosting.** Multi-tenant Entra, WorkOS AuthKit for the shared host, control-plane surface, per-tenant scheduler ceilings, admission control. Only needed to host anyone but ourselves. Also where **D-2** (`DefaultTenantId` fallback) and **D-5** (`ISystemScopeFactory` exists only because Service Bus messages carry no tenant) get paid.
- **Datastore gateway** (`spec/openspecs/datastore-service.md`) — replacing Azure SQL with the generic TS-on-Turso gateway. Design settled, unbuilt. Sequencing note recorded in that spec: phase 5 went first deliberately, and `AccessScope` stays on the .NET side because pushing scoping into the gateway would put authorization in the DB tier.
- **Experiments:** AST-aware edit tool, ripgrep search tool. Both `Proposed`.
- **`spec/TODO-public-ification.md` Phase A** — blocked on decisions, not code: flip the repo public (or split public/private), link JSR OIDC, confirm `@orchestra` scope ownership. The secret audit is done.
- **Roadmap "Later":** PO-role task decomposition, the memory loop, behavior-tier evals as a merge gate, multi-provider models.

### Small cleanups worth doing early because they are cheap

- **`JobPullRequestService` captive dependency in the Processor.** Registered singleton, consumes the scoped `JobProjectService`. The API side is fixed (now `AddScoped`). The Processor is not, and — verified, not assumed — it **still starts fine**, because `Host.CreateApplicationBuilder` does not enable `ValidateOnBuild`/`ValidateScopes` the way the API's `WebApplication.CreateBuilder` does in Development. It works today only because `DbConnectionFactory` is a singleton and the repositories are stateless wrappers over it. Fix by resolving it from the per-message DI scope `JobEventProcessor` already creates.
- **The `git-env.test.ts` Windows failure** above.

---

## 3. Things that will bite you

Gotchas 11–15 in [`HANDOFF-web-portal.md`](HANDOFF-web-portal.md) and §3 of [`HANDOFF-access-control-phase6.md`](HANDOFF-access-control-phase6.md) both still apply in full and are not repeated. The highest-value ones to have in your head before touching anything:

- **A session is a `Jobs` row** (`SessionKind='remote'`). There is no sessions table. This surprises everyone exactly once, and it is why visibility defaults key on `ActorType` rather than row type.
- **`AccessScope.Of(entity)` is only safe on a *loaded* entity** and throws on a constructed one. That throw is load-bearing.
- **The Processor and worker have no `HttpContext`** — this is the whole reason `AccessScope` is a parameter rather than ambient state. Do not "simplify" it.
- **DbUp journals by script name**, so `001_baseline.sql` only works against an empty database. See §5.
- **Never name a Dapper parameter `@Status`** (ADR-10).
- **The OpenAPI contract is build-time generated** (ADR-14). Run `scripts/generate-api-types.sh` after any DTO change and *verify the fields actually appear* — a phase-3 agent updated the C# and the OpenAPI doc but not the contract, and nothing failed.
- **Watch OR-precedence when adding predicates.** Phase 5 nearly shipped a leak this way; details in the phase-6 handoff.

---

## 4. Working agreements

- **Commit with `--no-gpg-sign`** — GPG hangs in this repo.
- Suites: `dotnet test tests/Orchestra.Shared.Tests`; `bun test` in Worker / AgentClient / Cli / Harness; `bun run typecheck` **and** `bun run bundle` in Web (the bundle step catches browser-bundle breakage the typecheck misses).
- **Specs must match reality or move to `spec/archive/`** — a standing rule with the same cultural weight as the migration rules in `AGENTS.md`. Agents read specs as context; a stale spec actively misleads them.
- **`orca` is the single surface** — a new endpoint without its `orca` subcommand is incomplete.
- Structural rules live in `tests/Orchestra.Shared.Tests/AccessScopeConformanceTests.cs` and `ArchitectureConformanceTests.cs`. Add to them rather than relying on review.

---

## 5. The deploy situation — read before pushing

**Nothing is pushed. Pushing to `main` auto-deploys** (`gh run list --workflow deploy-azure.yml`; the paths filter is `src/**`, so spec-only pushes do not deploy).

**Deploying phases 1–5 requires dropping and recreating the cloud database.** This is not optional and it is not a soft failure:

> `001_baseline.sql` is a *new* script name, so DbUp will happily run it against the existing deployed database. Every `IF OBJECT_ID(...) IS NULL` guard then sees the old tables and skips them — so `Jobs`, `Tasks`, and the rest keep their old shape with **no `TenantId` column**. Migration reports success, the app starts, and then every request fails with `Invalid column name 'TenantId'`.

ADR-16 §12 sanctions exactly this reset, at the last point where all data is disposable test data. It is still a destructive, outward-facing action and belongs to whoever owns the environment — not to an agent deciding on its own.

Also required at deploy time, from phase 4: `./deploy.sh` provisions `job-token-signing-key` in Key Vault before rolling either app, and both apps fail fast without it. **Never rotate that key casually** — it invalidates every unexpired agent token at once, and renewal cannot recover because renewal requires a currently-valid token.

### Configured nowhere, and therefore inert

- `Orchestra:Tenancy:CentralConfigRepoUrl` — unset means no team- or tenant-scope agent declaration is honoured. Safe default; phase 7 must make it per-tenant.
- `Orchestra:Governance:EstimatedJobCostUsd` — defaults to $0.50, deliberately conservative and explicitly unvalidated.
- **`SpendLimits` rows — none seeded, so no budget cap is enforced at all.** The enforcement path is live and tested; it simply has nothing to enforce. This is a product call, not an engineering one (see `HANDOFF-access-control.md` §7).

---

## 6. Picking this up

Start by reading, in order: this document, `HANDOFF-access-control-phase6.md`, then ADR-16 and **ADR-17** in `spec/decisions.md`. ADR-17 in particular explains three seams (`ISystemScopeFactory`, `AccessScope.Of`, `IRequestScope`) that you will otherwise be tempted to work around, and the reasoning for why each is shaped the way it is.

Then confirm the tree is green before changing anything — `dotnet build Orchestra.slnx` and `dotnet test tests/Orchestra.Shared.Tests` — so that any failure you see later is yours.

**On delegating the work:** phase 5 was mechanical in bulk and subtle in exactly three places — an OR-precedence leak, a DI field added without its constructor parameter, and two `AccessScope.System` uses that should have been request scopes. All three compiled, and none would have been caught by the existing tests. If you hand the mechanical part to a subagent, review those three categories by hand: predicates that mix `OR`, DI fields without matching assignments, and every new `AccessScope.System` call site.
