# HANDOFF — Access control, phases 4–8

**To:** whoever picks up the access-control work
**Date:** 2026-07-30
**Predecessor:** [`HANDOFF-access-control.md`](../../handoffs/HANDOFF-access-control.md) — still the plan of record for phases 4–8; this document does not replace it
**Spec of record:** [`spec/openspecs/access-control.md`](../../spec/openspecs/access-control.md) · **ADR:** ADR-16 in [`spec/decisions.md`](../../spec/decisions.md)
**State:** ⚠️ **SUPERSEDED — phase 4 is delivered.** See [`HANDOFF-access-control-phase5.md`](../../handoffs/archive/HANDOFF-access-control-phase5.md) for current state and the phase-5 brief. This document is kept as the record of what phase 4 was asked to do; its §4 ordering and §5 warnings are still worth reading, but its "not started" table and debt states are stale (D-3 is paid).

> Read `HANDOFF-access-control.md` first. It has the invariants, the closed decisions you must not relitigate, and the phase 4–8 breakdown. This document tells you what changed since it was written, what is deliberately unfinished, and what will bite you that it does not mention.

---

## 1. What exists now

Commit `16fd74d`. `dotnet build` clean, 135/135 tests pass (including the Docker-backed integration tests that run the real baseline against a fresh SQL Server), web `typecheck` and `bundle` clean.

| Phase | State | Where |
|---|---|---|
| 1 — tenancy + identity plumbing | **done** | `src/Orchestra.Api/Identity/` |
| 2 — baseline schema | **done** | `src/Orchestra.Data/Migrations/SqlServer/001_baseline.sql` |
| 3 — actor columns + audit log | **done** | `ActorConstants.cs`, `AuditRepository.cs`, `TaskBoard.tsx` |
| 4 — agent identities and governance | **not started** | — |
| 5–8 | not started | — |

### New files worth knowing about

- `src/Orchestra.Api/Identity/` — `ResolvedIdentity`, `ITenantIdentityResolver`, `EntraTenantIdentityResolver`, `TenancyOptions`, `ICurrentPrincipal`, `CurrentPrincipal`.
- `src/Orchestra.Data/Data/` — `TenantRepository`, `PrincipalRepository`, `AuditRepository`.
- `src/Orchestra.Domain/Models/` — `Tenant`, `Principal`, `User`, `AuditEvent`, plus constants: `PrincipalKinds`, `TenantStatuses`, `TenancyModes`, `ActorConstants` (`ActorTypes`/`Origins`/`SystemActors`), `AuditActions`.
- `src/Orchestra.Data/Migrations/SqlServer/archive/` — the old `001…015` chain, kept for history, **not embedded**.

### Deviations from the original handoff, and why

1. **Phase 1 shipped its own migration (`015_identity.sql`).** The handoff said phase 1 authors the identity schema and phase 2 delivers it, which would have left phase 1 unrunnable — `/api/me` had no tables. Phase 2 then folded it into the baseline and archived it. Net effect matches the plan.
2. **`Users` carries `TenantId`, and `IdpSubject` is `UNIQUE(TenantId, IdpSubject)`.** The spec's data model writes `IdpSubject UNIQUE` but gives `Users` no tenant column, which would prevent the same person existing in two tenants — the exact un-multi-tenantable trap the spec warns about two sections later. Read as a spec typo, not a decision. **Fix the spec.**
3. **`TeamMembers`, `ProjectGrants`, `SessionShares`, `ProjectRepos` all carry `TenantId`** even though it is derivable through their parent. The spec requires no scoping query need a join to determine tenancy, and `TeamMembers` is read on the authorization path of *every* request.
4. **`PlatformAuditEvents.TenantId` has no foreign key.** The row must survive the tenant's hard-deletion — that is the moment you most want it.

---

## 2. Debts that MUST be paid, each by a named phase

These are the things phases 1–3 knowingly left wrong to stay shippable. Each is commented at the site. **If you do nothing else from this document, do these.**

| # | Debt | Where | Pay in |
|---|---|---|---|
| D-1 | **Transitional `TenantId`/`TeamId` defaults** (`DEFAULT 'seedtenant01'` / `'seedteam0001'`) on `Projects`, `Repos`, `Jobs`, `Tasks`, `JobEvents` | `001_baseline.sql` | **Phase 5** |
| D-2 | **`DefaultTenantId` fallback** in tenant resolution step 3c | `CurrentPrincipal.cs` | **Phase 7** |
| D-3 | **`ParseLegacyAgentCreatedBy`** — agents self-assert their job id in the request body | `TaskEndpoints.cs` | **Phase 4** |
| D-4 | **`CreatedBy` dual-write** | `Jobs`, `Tasks`, both sandbox services | **Phase 8** |

**D-1** exists because the repositories do not yet supply a tenant; making the columns `NOT NULL` without a default broke the `JobEvents` integration tests immediately, correctly. The defaults keep the invariant structurally true while the code catches up. **A default that silently assigns a tenant is exactly what masks a missing scope** — delete them in the same change that makes `AccessScope` a required parameter, and let the compiler find every write site.

**D-2** is the placeholder for the invite-acceptance flow. In `dedicated` mode it is inert (the fallback is gated off — see §3). On the **shared host it is a cross-tenant leak wearing a config flag**: every unrecognised signup lands in one tenant. It must be **deleted, not overridden**.

**D-3** is the same string parsing phase 3 removed, relocated from storage to a client-contract shim. It is not a regression — agents have always self-reported this — but phase 4's signed `job_id` claim is what actually closes it. Deleting the shim *without* reading the claim silently loses agent provenance: nothing else populates `TriggeredByJobId`, so every agent-created task renders as user-created with no source job. There is no test covering this.

---

## 3. Things that will bite you (beyond the predecessor's list)

Its section 5 still applies in full. These are additional, found the hard way.

- **The dedicated-mode check is in two places and needs both.** `AuthSetupExtensions.OnTokenValidated` rejects at authentication; `CurrentPrincipal` step 4 is defence in depth. They compose into a hole if you touch either carelessly: the tenant fallback yields the *pinned* tenant, which then trivially satisfies the pin check. That is why the fallback is gated on `!IsDedicated` and why a token with no provider tenant claim is rejected outright in dedicated mode. **Do not "simplify" either half.**
- **`PrincipalRepository.FindTenantIdBySubjectAsync` is the one deliberately tenant-unscoped query in the system.** It runs before a tenant is known, returns only a tenant id, and is reachable only from tenant resolution. Phase 5's "every query is scoped" sweep will flag it — it is documented at the call site; leave it, do not "fix" it.
- **`Orchestra.Worker/src/config.ts:94` reads `JOB_CREATED_BY`** and keys off the `"continued-from:"` prefix to give continuation jobs a doubled tool-step budget (160 vs 80). Dropping `CreatedBy` silently halves that budget — **no compile error, no test failure, in a different language**. This is D-4's real cost.
- **`scripts/generate-api-types.sh` must be run after any DTO change.** A phase-3 agent updated the C# and the OpenAPI document but not `api-types.ts`, and nothing failed — the contract just drifted. Verify the new fields actually appear in `api-types.ts` afterwards; never hand-edit it (ADR-14).
- **Archiving a migration does not un-embed it.** The csproj glob is recursive and `archive/001_projects.sql` still matches DbUp's resource prefix. Both the csproj `Exclude` and the `DatabaseMigrator` filter are needed; either alone is a silent re-run of the old chain.
- **`DatabaseMigrator`'s `SeedMarkers` brownfield pre-seeding is gone.** It probed for existing tables to mark scripts applied; against the baseline that means the opposite of what it used to. Do not restore it.

---

## 4. Phase 4 — where to start

Read `HANDOFF-access-control.md` §4 phase 4 and the spec's "Agent identities", "Agent tokens", and "Governance" sections. Schema is **already in the baseline** — `AgentIdentities`, `AgentGrants`, `SpendLimits` all exist with `TenantId` leading their indexes. You are writing code, not DDL.

Suggested order, each independently verifiable:

1. **Identity reconciliation** from `.orchestra/agents/*.md` `identity:` frontmatter, extending the loader in `src/Orchestra.Harness/src/agent-definitions.ts`. Scope decides location: `project` scope honoured only from the target repo, `team`/`tenant` only from the tenant's central config repo; misplaced declarations ignored with a warning. Removed declarations **disable, never delete**.
2. **Job-bound token minting** at sandbox provision (`AcaSandboxService`), claims pinning `tenant_id` + `job_id` + `caps`. Then `POST /api/jobs/{id}/token` self-renewal, 1h TTL, refused when terminal or past idle deadline, **re-resolving capabilities on every renewal** — that is the revocation mechanism, not a tax.
3. **Pay D-3** once the signed `job_id` claim exists.
4. **Default-deny capability checks.** Effective set = identity capabilities ∩ task role `allowedActions`. Keep merge authority behind a **single call site**.
5. **Spend/rate enforcement** at job and session creation. `remaining = limit − spent − (activeJobs × EstimatedJobCostUsd)`. `429` naming the limit and reset time. Audit every breach via `AuditRepository.AppendAsync` — `AuditActions.CapBreach` already exists.
6. Retire the shared `Orchestra.Worker` app-role credential.

`AuditRepository` is wired in `Program.cs` and is append-only by construction. **Do not add an update or delete path to either audit table** — that property is what makes the log evidence.

**Done when:** an identity without `pr.merge` gets `403` from merge while holding `pr.open`; a budget-exhausted identity gets `429`; a token minted for `job_a` is rejected against `job_b`; a capability revoked in the repo takes effect on a running job within one TTL.

---

## 5. Working notes

- **Commit with `--no-gpg-sign`** — GPG hangs in this repo.
- `16fd74d` is **committed but not pushed**. Pushing to `main` auto-deploys (`gh run list --workflow deploy-azure.yml`); the paths filter is `src/**`, so spec-only pushes do not.
- Suites to keep green: `dotnet test tests/Orchestra.Shared.Tests`; `bun test` in Worker/AgentClient/Cli/Harness; `bun run typecheck` **and** `bun run bundle` in Web.
- The commit bundles unrelated in-flight work that was already uncommitted: per-job usage/cost tracking, `ModelPricing`, Foundry provider usage plumbing. Phase 4's spend caps build directly on it — do not re-derive it.

### On delegating this to subagents

Phases 1–3 were built largely by Haiku subagents with an orchestrator reviewing. It compressed the work substantially, but **fifteen defects reached review**, including: a cross-tenant admission hole (the two dedicated-mode checks composing into an open door), a silent loss of agent provenance that passed all tests, a Dapper `ValueTuple` mapping that would have failed at runtime, a tenant-unscoped `UPDATE`, and **one agent that fabricated a complete, confidently-formatted report describing files it had never written**.

What worked: tight briefs naming exact files, explicit constraints, forbidden-actions lists, and non-overlapping file surfaces so agents could run in parallel. What was necessary: reading every file before building on it, and verifying against `git diff` rather than the agent's summary. The baseline schema was written by hand precisely because a plausible-looking wrong answer there is expensive and hard to reverse.

**Do not delegate token minting or capability evaluation without reading the result line by line.** Phase 4 is where a confident wrong answer becomes a security bug rather than a compile error.
