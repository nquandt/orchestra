# HANDOFF — Orchestra: current state and the road to product-ready

**Date:** 2026-08-01
**Status:** access control phases 1–6 shipped (plus phase 8's CLI half), the local stack runs end to end, **and the web portal has been redesigned**. **34 commits on `main`, none pushed** — deliberately, see §4.
**This is the front door.** Start here. Everything else is linked from it.

| Document | Covers |
|---|---|
| [`TESTING-LOCALLY.md`](TESTING-LOCALLY.md) | **Start here to see it work.** Bring the whole stack up on one machine and drive the access-control rules by hand, with two people, in a browser |
| [`DEPLOYING.md`](DEPLOYING.md) | **Read before pushing.** Standing up a fresh resource group instead of resetting the current database — and the CI secret that will otherwise deploy to the old one |
| [`handoffs/PROMPT-deploy-fresh-rg.md`](handoffs/PROMPT-deploy-fresh-rg.md) | Ready-to-paste prompt for an agent carrying out that deployment |
| [`handoffs/HANDOFF-acp-as-default.md`](handoffs/HANDOFF-acp-as-default.md) | **Most recent.** ACP is now the default path for worker sandboxes (ADR-20 decision 5) — and the five gaps that flipping it exposed |
| [`handoffs/HANDOFF-acp-over-orca.md`](handoffs/HANDOFF-acp-over-orca.md) | ACP over our own agent at parity + plan/ask modes (ADR-20 phases 1–2) |
| [`handoffs/PROMPT-acp-over-orca.md`](handoffs/PROMPT-acp-over-orca.md) | The brief the above answers. Phases 1–2 delivered; phase 3 (opencode) is still to do |
| [`handoffs/HANDOFF-web-redesign-delivered.md`](handoffs/HANDOFF-web-redesign-delivered.md) | **Most recent.** The portal redesign: what shipped, the four bugs it found, and how the access-control affordances were verified |
| [`handoffs/HANDOFF-local-stack.md`](handoffs/HANDOFF-local-stack.md) | The local stack, the four bugs running it found, and what an Azure gate must still cover |
| [`handoffs/HANDOFF-access-control-phase7.md`](handoffs/HANDOFF-access-control-phase7.md) | Access-control brief — what phases 1–6 built, what 7 inherits, the traps |
| [`handoffs/HANDOFF-access-control.md`](handoffs/HANDOFF-access-control.md) | Plan of record for phases 7–8: invariants, closed decisions, product calls |
| [`handoffs/archive/`](handoffs/archive/) | Delivered briefs (access control 4–6, web portal, web redesign). Their "things that will bite you" sections are still accurate |
| [`spec/README.md`](spec/README.md) · [`spec/roadmap.md`](spec/roadmap.md) · [`spec/decisions.md`](spec/decisions.md) | Document map · sequencing · ADRs (**16** access control, **17** `AccessScope` plumbing, **18** phase-6 row-level rules, **19** local stack + agent job binding) |

---

## 1. Where the system actually is

Orchestra is **built and iterating**. The platform, agent stack, CLI, and web portal were deployed and verified live on 2026-07-15. Since then, six phases of access control landed locally. **None of it has been deployed**, but as of 2026-07-31 it has been **run as a whole system** against the local stack — which is how the four bugs in §1 "The gap that was here" were found.

Framing that still governs every boundary decision: Orchestra is **three products that must stay separable** — a coding agent (`@orchestra/agent` + harness), a work-graph platform (API/Processor/tasks), and a tool (`orca`) that composes them.

### Green as of this handoff

- `dotnet build Orchestra.slnx` clean.
- **226/226** `Orchestra.Shared.Tests`, including Docker-backed integration tests against the real baseline.
- **45/0/2** `scripts/verify-local-stack.sh` against the full compose stack from a cold database.
- CLI 70/70. Web `typecheck`, `bundle` and **`test` (22)** clean. AgentClient 34/34. `api-types.ts` regenerated and verified.
- **A real agent turn now runs locally** against Azure AI Foundry — see [`TESTING-LOCALLY.md`](TESTING-LOCALLY.md) §7. Until 2026-08-01 it never had, for a reason unrelated to the missing model.
- **One pre-existing failure**: `src/Orchestra.Worker/src/bootstrap/git-env.test.ts` (Windows backslash escaping). Confirmed against a clean tree.
- Two-user session-sharing walkthrough passes **26/26** against a live API on an empty database (`scripts/verify-access-control-phase6.sh`).

### What access control actually delivers now

Every repository read and write takes an `AccessScope` first — an unscoped query does not compile. Two tenants on one database cannot see each other. **Within** a tenant, a human's remote session is private by default and an agent's job is team-visible (keyed on the actor, because a session is just a `Jobs` row); colleagues get **404** for what they cannot read and **403** for what they can read but may not do; sessions are shared explicitly as `viewer` or `collaborator`; and the global event feed is filtered per event rather than per tenant.

### The gap that was here — now closed locally

This section used to read "the system has never been run end to end since the schema changed." It has
now been run. `./dev.sh` stands up the full stack and `scripts/verify-local-stack.sh` passes
**42/0/2** from a cold database, covering the job lifecycle, the session lifecycle, and governance —
not just the authorization boundary.

**Running it found four bugs that had compiled and passed all 224 tests**, including one that made
every request 500 without an Azure account and one that stopped an agent reading its own job (a
regression from phases 5–6 that would have broken every autonomous job on deploy). All four are fixed;
see [`handoffs/HANDOFF-local-stack.md`](handoffs/HANDOFF-local-stack.md) §2.

**What is still unproven** is bounded and written down: the divergence register in
[`spec/openspecs/local-stack.md`](spec/openspecs/local-stack.md). The two entries that matter most are
**real identity** and **cross-tenant isolation at the endpoint layer** — neither is drivable locally,
and both are on the Azure-gate list in the handoff's §5.

---

## 2. What is left to be product-ready

Ordered by what I would actually do next. A recommendation, not a decree.

### Tier 1 — prove what is already built

1. ~~**Stand up the local stack and run a full regression.**~~ **Done** — [`spec/openspecs/local-stack.md`](spec/openspecs/local-stack.md) is 🟢 Delivered and LQ-01…05 are resolved. `./dev.sh` + `bash scripts/verify-local-stack.sh` → 42/0/2.

   ~~**CI (LQ-03) is written but unproven.**~~ **CI has now run, and is green** (2026-08-05, PR #20).
   `.github/workflows/local-stack.yml` executes the whole regression, the session-files and
   agent-modes scripts, the ACP parity gate and the Playwright cover. The predicted round of fixing
   was needed and is done: **CI has no Foundry credentials, so no worker survives startup**, and
   three checks were reporting that environmental fact as a product failure. All three now SKIP the
   tiers that need a live model — read from the worker's own log, so any *other* provisioning
   failure still fails — and the failure output now dumps the container's logs, without which the
   real message was invisible. Details in
   [`handoffs/HANDOFF-acp-over-orca.md`](handoffs/HANDOFF-acp-over-orca.md) §3b.

   **The consequence to hold in mind:** the sandbox-dependent assertions in
   `verify-session-files.sh` and the browser cover do not cover anything in CI. They cover locally,
   where credentials exist. Making them real in CI is a credentials problem, not a test problem.

1b. **A second Azure resource group as the final gate (LQ-04).** Now worth doing, because the local
   stack has absorbed everything it can and the remainder is enumerated rather than guessed. The
   must-cover list is in [`handoffs/HANDOFF-local-stack.md`](handoffs/HANDOFF-local-stack.md) §5 —
   headed by real identity and cross-tenant isolation at the endpoint layer, which are the two I would
   not deploy without.

   **[`DEPLOYING.md`](DEPLOYING.md) is the runbook for this**, and it doubles as the answer to §4:
   deploying into a *new* resource group avoids the database reset entirely, because a new database is
   empty and the baseline applies as intended. It is also reversible — the current environment keeps
   running until you choose to retire it.

1c. ~~**Web portal redesign.**~~ **Done** — [`spec/openspecs/web-redesign.md`](spec/openspecs/web-redesign.md) is 🟢 Delivered and WQ-01…08 are resolved. A design system on Tailwind v4 + Radix, navigation on every route, TanStack Query, route-level code splitting, and a rebuilt transcript. **assistant-ui was rejected on evidence** (WQ-08): its rendering primitives do not re-render on message changes at 0.15.1 or 0.14.29 under React 19.2, reproduced in ~30 lines of its own API. Details in [`handoffs/HANDOFF-web-redesign-delivered.md`](handoffs/HANDOFF-web-redesign-delivered.md).

2. **Access control phase 8 — the web half.** ~~Share dialog and visibility badge in `SessionView.tsx`~~ and 403/404 handling in `services/api.ts` **shipped 2026-08-01**. Still outstanding: team and grant management, agent admin with spend dashboards, audit views.

   Note the correction: this item used to claim "no server work in front of it". **That was wrong.** `TeamMemberDto` carried only a 12-character `principalId` and nothing in the API mapped one to a person, so a share picker could only ever show an opaque id. It now carries `displayName`/`kind`/`email`. Check the same assumption before starting the remaining surfaces.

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
- **`AccessScope.TeamIds` is advisory; the `TeamMembers` table is authoritative.** SQL predicates run `EXISTS` against the table and ignore the scope's list. **But the checks that do *not* run in SQL must read it** — omitting it is what made team-scoped spend limits silently inert.
- **An agent's scope carries no teams**, so it reaches its own job only through `AccessScope.BoundJobId`, set from the token's signed `job_id` claim. Remove that branch from `ScopeSql.JobRead` and every sandbox 404s on a human-started job.
- **A governance cap of `0` means "none allowed", not "unset".** `NULL` is unset. Testing `is > 0` on those nullable columns made the strictest setting the most permissive.
- **`AccessScope.Of(entity)` is only safe on a *loaded* entity** and throws on a constructed one. That throw is load-bearing.
- **The Processor and worker have no `HttpContext`** — the whole reason `AccessScope` is a parameter rather than ambient state. Do not "simplify" it.
- **DbUp journals by script name**, so `001_baseline.sql` only applies to an empty database. See §4.
- **Never name a Dapper parameter `@Status`** (ADR-10).
- **The OpenAPI contract is build-time generated** (ADR-14). Run `scripts/generate-api-types.sh` after any DTO change and *verify the fields appear*. Phase 6 found `/api/me` had been untyped since phase 1 — check for `.Produces<T>()` on any endpoint whose DTO you touch.

---

## 4. The deploy situation — read before pushing

**Nothing is pushed. Pushing to `main` auto-deploys** (`gh run list --workflow deploy-azure.yml`; the paths filter is `src/**`, so spec-only pushes do not deploy).

**There are two ways forward, and the second is now preferred — see [`DEPLOYING.md`](DEPLOYING.md).**
Deploying *onto this environment* requires dropping and recreating the cloud database. Deploying into
a *fresh resource group* does not, because a new database is empty. Everything below describes the
first option, and remains true if you choose it.

**Deploying phases 1–6 onto the existing environment requires dropping and recreating the cloud database.** Not optional, and not a soft failure:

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
