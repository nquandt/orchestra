# HANDOFF — Orchestra: current state and the road to product-ready

**Date:** 2026-07-31
**Status:** access control phases 1–6 shipped (plus phase 8's CLI half). **16 commits on `main`, none pushed** — deliberately, see §4.
**This is the front door.** Start here. Everything else is linked from it.

| Document | Covers |
|---|---|
| [`handoffs/HANDOFF-access-control-phase7.md`](handoffs/HANDOFF-access-control-phase7.md) | Access-control brief — what phases 1–6 built, what 7 inherits, the traps |
| [`handoffs/HANDOFF-access-control.md`](handoffs/HANDOFF-access-control.md) | Plan of record for phases 7–8: invariants, closed decisions, product calls |
| [`handoffs/archive/`](handoffs/archive/) | Delivered briefs (access control 4–6, web portal). Their "things that will bite you" sections are still accurate |
| [`spec/README.md`](spec/README.md) · [`spec/roadmap.md`](spec/roadmap.md) · [`spec/decisions.md`](spec/decisions.md) | Document map · sequencing · ADRs (**16** access control, **17** `AccessScope` plumbing, **18** phase-6 row-level rules) |

---

## 1. Where the system actually is

Orchestra is **built and iterating**. The platform, agent stack, CLI, and web portal were deployed and verified live on 2026-07-15. Since then, six phases of access control landed locally and **none of it has been deployed or run as a whole system.**

Framing that still governs every boundary decision: Orchestra is **three products that must stay separable** — a coding agent (`@orchestra/agent` + harness), a work-graph platform (API/Processor/tasks), and a tool (`orca`) that composes them.

### Green as of this handoff

- `dotnet build Orchestra.slnx` clean.
- **224/224** `Orchestra.Shared.Tests`, including Docker-backed integration tests against the real baseline.
- CLI 70/70. Web `typecheck` and `bundle` clean. `api-types.ts` regenerated and verified.
- **One pre-existing failure**: `src/Orchestra.Worker/src/bootstrap/git-env.test.ts` (Windows backslash escaping). Confirmed against a clean tree.
- Two-user session-sharing walkthrough passes **26/26** against a live API on an empty database (`scripts/verify-access-control-phase6.sh`).

### What access control actually delivers now

Every repository read and write takes an `AccessScope` first — an unscoped query does not compile. Two tenants on one database cannot see each other. **Within** a tenant, a human's remote session is private by default and an agent's job is team-visible (keyed on the actor, because a session is just a `Jobs` row); colleagues get **404** for what they cannot read and **403** for what they can read but may not do; sessions are shared explicitly as `viewer` or `collaborator`; and the global event feed is filtered per event rather than per tenant.

### The honest gap

**The system has never been run end to end since the schema changed.** What is verified is the authorization boundary, at the API and at the data layer. What is *not* verified is the path that constitutes the product: a human creates a session → a sandbox provisions → a worker attaches → an agent takes a turn → events flow through Service Bus → the Processor writes back → the human reads the transcript. That path crosses every component, and access control touched every component.

This is the single largest risk in the repository right now, and §2 item 1 is about closing it.

---

## 2. What is left to be product-ready

Ordered by what I would actually do next. A recommendation, not a decree.

### Tier 1 — prove what is already built

1. **Stand up the local stack and run a full regression.** Spec: [`spec/openspecs/local-stack.md`](spec/openspecs/local-stack.md) (Proposed).

   `docker-compose.yaml` already stands up SQL Server, the Azure Service Bus emulator, Azurite, the API, and the Processor — but it was **last touched 2026-07-17**, before any access-control work, and nothing in CI runs it. It is missing the phase-4 job-token signing key, the phase-6 local-dev auth flag, the web service, and a worker-image build. Nothing fails when it goes stale, which is why it did.

   Making it work, seeding it deterministically, and writing `scripts/verify-local-stack.sh` is what turns "the tests pass" into "the product works". **The spec has five open questions** (LQ-01…05) worth answering during the work — most importantly whether local identity stays header-based or moves to a real OIDC container, which is also how debt **D-6** gets paid.

   *Alternative considered:* deploying to a second Azure resource group. That is the only way to test ACA Sandboxes, managed identity, Key Vault, and Foundry together, and it is worth doing as a **final gate** — but as the primary loop it is slow, costs money per iteration, and puts a deploy between a change and a result.

2. **Access control phase 8 — the web half.** Phases 1–6 are enforced but invisible: nothing in the portal shows visibility, shares, teams, or grants. Share dialog and visibility badge in `SessionView.tsx`, team and grant management, agent admin with spend dashboards and audit views, 403/404 handling in `services/api.ts`. `api-types.ts` already carries every DTO this needs, so there is no server work in front of it.

   Also carries debt **D-4**: retire the `CreatedBy` dual-write. The worker reads it as `JOB_CREATED_BY` to detect continuation jobs (`Orchestra.Worker/src/config.ts`), so the column and that worker contract must change in lockstep. It is also the natural moment to fix agent-created sessions having no owner (phase-7 handoff §3).

### Tier 2 — real gaps in the factory loop

3. **Notifications (`WaitingHuman` → browser/push).** Without them a human polls the board to discover an agent is blocked on them. The single biggest UX gap in the human-in-the-loop story that `vision.md` calls a first-class citizen.
4. **Agent-side `add_repo` tool.** The one deferred W5 item, gated by an `allowAgentRepoAdd` flag (default off). Rides the existing `addRepoToSession` worker path — additive.
5. **Multi-repo autonomous jobs.** The worker and PR plumbing already support the manifest; jobs are not wired to it. Also the per-URL credential helper, which lifts the one-credential-per-session constraint.
6. **File explorer / diff review in the web portal.**

### Tier 3 — deliberately deferred

- **Access control phase 7 — hosting.** Multi-tenant Entra, WorkOS AuthKit for the shared host, control-plane surface, per-tenant ceilings, admission control. Only needed to host anyone but ourselves. Pays **D-2**, **D-5**, **D-6**, **D-7**.
- **Datastore gateway** ([`spec/openspecs/datastore-service.md`](spec/openspecs/datastore-service.md)) — replacing Azure SQL with the TS-on-Turso gateway. Design settled, unbuilt. `AccessScope` stays on the .NET side deliberately: pushing scoping into the gateway would put authorization in the DB tier.
- **Experiments:** AST-aware edit tool, ripgrep search tool. Both `Proposed`.
- **[`spec/TODO-public-ification.md`](spec/TODO-public-ification.md) Phase A** — blocked on decisions, not code. Secret audit done.
- **Roadmap "Later":** PO-role task decomposition, the memory loop, behavior-tier evals as a merge gate, multi-provider models.

### Cheap cleanups

- **`JobPullRequestService` captive dependency in the Processor.** Registered singleton, consumes the scoped `JobProjectService`. The API side is fixed (`AddScoped`). The Processor still starts fine — verified, not assumed — because `Host.CreateApplicationBuilder` does not enable `ValidateOnBuild`/`ValidateScopes` the way the API's `WebApplication.CreateBuilder` does in Development. It works today only because `DbConnectionFactory` is a singleton and the repositories are stateless. Fix by resolving it from the per-message DI scope `JobEventProcessor` already creates.
- **The `git-env.test.ts` Windows failure** above.

---

## 3. Things that will bite you

§3 of the [phase-7 handoff](handoffs/HANDOFF-access-control-phase7.md) and gotchas 11–15 in [`handoffs/archive/HANDOFF-web-portal.md`](handoffs/archive/HANDOFF-web-portal.md) apply in full and are not repeated. The highest-value ones to hold in your head:

- **A session is a `Jobs` row** (`SessionKind='remote'`). There is no sessions table. This is why visibility defaults key on `ActorType` rather than row type.
- **Row-level rules live only in `ScopeSql`.** A repository must never add one locally — six copies would drift, and the drift is invisible until it leaks.
- **Every read predicate must collapse to the tenant predicate for a `System` scope.** Get it wrong and nothing throws: background work silently stops seeing rows it must act on, and it presents as jobs hanging for no reason.
- **`AccessScope.TeamIds` is advisory; the `TeamMembers` table is authoritative.** SQL predicates run `EXISTS` against the table and ignore the scope's list.
- **`AccessScope.Of(entity)` is only safe on a *loaded* entity** and throws on a constructed one. That throw is load-bearing.
- **The Processor and worker have no `HttpContext`** — the whole reason `AccessScope` is a parameter rather than ambient state. Do not "simplify" it.
- **DbUp journals by script name**, so `001_baseline.sql` only applies to an empty database. See §4.
- **Never name a Dapper parameter `@Status`** (ADR-10).
- **The OpenAPI contract is build-time generated** (ADR-14). Run `scripts/generate-api-types.sh` after any DTO change and *verify the fields appear*. Phase 6 found `/api/me` had been untyped since phase 1 — check for `.Produces<T>()` on any endpoint whose DTO you touch.

---

## 4. The deploy situation — read before pushing

**Nothing is pushed. Pushing to `main` auto-deploys** (`gh run list --workflow deploy-azure.yml`; the paths filter is `src/**`, so spec-only pushes do not deploy).

**Deploying phases 1–6 requires dropping and recreating the cloud database.** Not optional, and not a soft failure:

> `001_baseline.sql` is a *new* script name, so DbUp will happily run it against the existing deployed database. Every `IF OBJECT_ID(...) IS NULL` guard then sees the old tables and skips them — so `Jobs`, `Tasks`, and the rest keep their old shape with **no `TenantId` column**. Migration reports success, the app starts, and every request fails with `Invalid column name 'TenantId'`.

ADR-16 §12 sanctions exactly this reset, at the last point where all data is disposable test data. It is still a destructive, outward-facing action and belongs to whoever owns the environment — not to an agent deciding on its own.

**Phase 6 adds one wrinkle:** the first principal to authenticate against a freshly seeded tenant becomes owner of its default team (ADR-18 decision 5). On a real deployment that should be the operator, so whoever makes the first authenticated request after the reset is choosing the tenant's owner. Verify afterwards with `orca team members <teamId>`.

Also required, from phase 4: `./deploy.sh` provisions `job-token-signing-key` in Key Vault before rolling either app, and both apps fail fast without it. **Never rotate that key casually** — it invalidates every unexpired agent token at once, and renewal cannot recover because renewal requires a currently-valid token.

### Configured nowhere, and therefore inert

- `Orchestra:Tenancy:CentralConfigRepoUrl` — unset means no team- or tenant-scope agent declaration is honoured. Safe default; phase 7 must make it per-tenant.
- `Orchestra:Governance:EstimatedJobCostUsd` — defaults to $0.50, deliberately conservative and explicitly unvalidated.
- **`SpendLimits` rows — none seeded, so no budget cap is enforced at all.** The enforcement path is live and tested; it has nothing to enforce. A product call, not an engineering one.
- `Orchestra:LocalDev:AuthEnabled` — must stay unset everywhere but a developer machine (debt D-6).

---

## 5. Working agreements

- **Commit with `--no-gpg-sign`** — GPG hangs in this repo.
- **Do not push** without an explicit decision from the owner; see §4.
- Suites: `dotnet test tests/Orchestra.Shared.Tests`; `bun test` in Worker / AgentClient / Cli / Harness; `bun run typecheck` **and** `bun run bundle` in Web (the bundle step catches browser-bundle breakage the typecheck misses).
- **Specs must match reality or move to `spec/archive/`** — a standing rule with the same cultural weight as the migration rules in `AGENTS.md`. Agents read specs as context; a stale spec actively misleads them. The same now applies to handoffs: delivered ones go to `handoffs/archive/`.
- **`orca` is the single surface** — a new endpoint without its `orca` subcommand is incomplete.
- Structural rules live in `tests/Orchestra.Shared.Tests/AccessScopeConformanceTests.cs` and `ArchitectureConformanceTests.cs`. Add to them rather than relying on review.

### On delegating

Phases 5 and 6 were both mechanical in bulk and subtle in a handful of places, and **in every case the bug compiled and passed the existing tests**:

- *Phase 5:* an OR-precedence leak, a DI field added without its constructor parameter, two `AccessScope.System` uses that should have been request scopes.
- *Phase 6:* a non-null property default that silently disabled the visibility rule, a test fixture whose assertions passed vacuously, and a freshly provisioned tenant with no owner — the last visible only from a live request.

If you delegate the mechanical part, review those categories by hand and run the end-to-end check yourself. That pattern is the argument for §2 item 1.
