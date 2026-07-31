# HANDOFF — Access control, phases 5–8

**To:** whoever picks up the access-control work
**Date:** 2026-07-31
**Predecessors:** [`HANDOFF-access-control.md`](../../handoffs/HANDOFF-access-control.md) — still the plan of record for phases 5–8 · [`HANDOFF-access-control-phase4.md`](../../handoffs/archive/HANDOFF-access-control-phase4.md) — the phase-4 brief, now delivered
**Spec of record:** [`spec/openspecs/access-control.md`](../../spec/openspecs/access-control.md) · **ADR:** ADR-16 in [`spec/decisions.md`](../../spec/decisions.md)
**State:** phases 1–4 complete and committed, **not pushed**. Phase 5 (`AccessScope` through the data layer) is next.

> Read `HANDOFF-access-control.md` first for the invariants and the closed decisions. This document
> covers what phase 4 actually shipped, what it deliberately left, and what will bite you.

---

## 1. What exists now

`dotnet build` clean. **192/192** `Orchestra.Shared.Tests` (was 135), including Docker-backed
integration tests against the real baseline. Harness 51, CLI 70, AgentClient 28, Worker 42.
Web `typecheck` and `bundle` clean. `api-types.ts` regenerated.

| Phase | State | Where |
|---|---|---|
| 1 — tenancy + identity plumbing | **done** | `src/Orchestra.Api/Identity/` |
| 2 — baseline schema | **done** | `Migrations/SqlServer/001_baseline.sql` |
| 3 — actor columns + audit log | **done** | `ActorConstants.cs`, `AuditRepository.cs` |
| 4 — agent identities and governance | **done** | see below |
| 5 — `AccessScope` through the data layer | **not started** | — |
| 6–8 | not started | — |

### Phase 4 surface

- **Domain** (`Orchestra.Domain/Models/`) — `Capabilities`, `RoleActions`, `AgentIdentity`,
  `AgentGrant`, `SpendLimit`, `AgentIdentityDeclaration`, `DeclarationPlacement`, `AgentSourceRef`,
  `AgentAuthorization` + `TaskProvenance`. The authorization *decisions* are pure functions in
  Domain; the API layer only maps them to HTTP results. That is why they are directly testable.
- **Tokens** — `JobTokenService` (Orchestra.Orchestration) mints HS256 tokens pinning
  `tenant_id`/`job_id`/`caps`. `AuthSetupExtensions` registers a second scheme plus a policy scheme
  that routes by issuer. `IAgentJobContext` projects validated claims.
- **Capability enforcement** — `CapabilityGuard` and `MergeAuthority` (the single merge call site).
- **Reconciliation** — `AgentIdentityReconciler` + `POST /api/agents/reconcile`, driven by the
  worker on job startup (`Orchestra.Worker/src/agent-reconcile.ts`).
- **Spend** — `SpendLimitEnforcer` at job and session creation.
- **Renewal** — `POST /api/jobs/{id}/token`, with the worker loop in `token-renewal.ts`.

### Verified end to end, not just unit-tested

Against a real API process and a real SQL Server, with genuinely minted tokens:

- an identity holding `pr.open` but not `pr.merge` gets **403** from merge; with `pr.merge` it
  passes authorization;
- a token minted for `job_alpha` is **403** against `job_beta`, for both actions and renewal;
- a zero-capability token is **403** everywhere — default deny is real;
- renewal re-resolves capabilities **from the database**, returning a token whose subject is the
  resolved identity rather than the one the presented token asserted;
- an agent-created task persists `ActorType='agent'`, `TriggeredByJobId='job_alpha'`,
  `Origin='agent'` from the **signed claim**, with no `agent:` string anywhere in the request body.

---

## 2. Debts — one paid, three outstanding

| # | Debt | Where | Pay in | State |
|---|---|---|---|---|
| D-1 | Transitional `TenantId`/`TeamId` column defaults | `001_baseline.sql` | **Phase 5** | outstanding |
| D-2 | `DefaultTenantId` fallback | `CurrentPrincipal.cs` | **Phase 7** | outstanding |
| D-3 | `ParseLegacyAgentCreatedBy` | `TaskEndpoints.cs` | Phase 4 | **paid** |
| D-4 | `CreatedBy` dual-write | Jobs, Tasks, sandbox services | **Phase 8** | outstanding |

**D-3 is paid, and now has the test it never had.** `TaskProvenance.Resolve` is a pure function with
tests covering agent provenance, human provenance, and the case that matters most: a request body
can no longer forge agent provenance. `Job.TenantId` was added to the model (read-only — the write
path still relies on D-1's default, which is phase 5's job).

**D-1 is now also phase 4's problem to hand over cleanly.** Job token minting reads `Job.TenantId`,
which today comes from the column default. When you make `AccessScope` required and delete the
defaults, `JobProvisioner.MintJobTokenAsync` must get a real tenant or it refuses to mint — and a
job with no token gets **no API credential at all**. Check that path explicitly.

---

## 3. Things that will bite you

The predecessors' lists still apply in full. These are new.

- **`AddOrchestraAuth` must stay after Key Vault registration in `Program.cs`.** The signing key is
  a vault secret read eagerly when the validation scheme is built. This ordering was wrong when
  phase 4 started and produced no error — every deployed environment would have believed it had no
  signing key, which is also the valid local-dev state, so nothing would have complained.
- **The Processor mints tokens too.** It shares `JobProvisioner`, so it needs
  `AgentIdentityRepository`, `JobTokenOptions`, `JobTokenService`, and `JobCapabilityResolver`
  registered. A missing registration here is a DI failure at the first scheduled job, not at build.
- **Never rotate `job-token-signing-key` casually.** It invalidates every unexpired agent token at
  once, and renewal cannot recover because renewal requires a currently-valid token. `deploy.sh`
  creates it only when absent, deliberately.
- **`MapInboundClaims = false` on the job-token scheme is load-bearing.** The default mapping
  rewrites `sub` to the long `ClaimTypes.NameIdentifier` URI, and every agent-principal lookup would
  silently return null.
- **`ICurrentPrincipal` deliberately returns null for agent tokens.** Without that guard it would
  treat the token's `sub` as an IdP subject and JIT-provision a *user* principal for the agent —
  inventing a human that does not exist. Do not "fix" it by making it resolve agents; agent requests
  go through `IAgentJobContext`.
- **Two dedicated-mode checks now exist, not one.** Entra tokens are checked in the Entra scheme's
  `OnTokenValidated`; job tokens carry a signed `tenant_id` and are checked in the job scheme's.
  Touching one does not cover the other.
- **The bootstrap identity is a deliberate compromise — revisit it.** `default-worker` is
  auto-provisioned on first use holding every capability *except* `pr.merge`, so enabling governance
  was not a functional regression. It is real, auditable, and narrowable via
  `Orchestra:Governance:BootstrapCapabilities`, but it is broader than anything a repo would declare.
  Narrowing it is a product decision someone should actually make.
- **`Repos` have no `ProjectId`** — projects reference repos, many-to-many. Project-scope declaration
  binding therefore comes from the *job's* project, not the repo registry.
- **`bootstrap/git-env.test.ts` fails on Windows** — pre-existing (verified against `f78b281`), a
  path-escaping issue in the test, not the code. It passes in CI/Linux.

---

## 4. Phase 5 — where to start

Read `HANDOFF-access-control.md` §4 phase 5. In short: `AccessScope(TenantId, PrincipalId?, TeamIds,
Kind)` as a required first parameter on every repository method, a `ScopeSql` helper always leading
with `TenantId`, `AccessScope.System(tenantId)` wired into `JobEventProcessor` and the scheduler
first, then user scopes. Delete D-1's column defaults in the same change and let the compiler find
every write site.

**New call sites phase 4 added that phase 5 must scope**, and which did not exist when the original
plan was written:

- `AgentIdentityRepository` — every method already takes `tenantId` explicitly and leads with it, so
  it is a mechanical conversion to `AccessScope`.
- `JobRepository.SumCostByActorAsync` / `SumCostByTenantAsync` / `CountByActorSinceAsync` /
  `CountByTenantSinceAsync` / `CountActiveByActorAsync` / `CountActiveByTenantAsync` — all six are
  already tenant-scoped.
- `JobCapabilityResolver` and `SpendLimitEnforcer` both take `tenantId` as a parameter today; they
  become `AccessScope` consumers.

`PrincipalRepository.FindTenantIdBySubjectAsync` remains the one deliberately unscoped query. It is
documented at the call site — leave it.

**Done when:** removing the parameter from any repository method fails the build;
`grep -r "AccessScope.System"` returns only Processor, scheduler, and migration call sites.

---

## 5. Deploying phase 4

`./deploy.sh` handles the new requirement automatically: `step_job_token_key` generates
`job-token-signing-key` in Key Vault when absent, and it is a precondition of both `step_api` and
`step_processor`, so any flag combination — including the CI `--api` path — provisions it before
rolling a revision. `./deploy.sh --job-token-key` runs it alone.

Both apps fail fast at startup if the key is missing in a deployed environment. That is intentional:
a crash naming the remediation is better than a healthy-looking API that hands every sandbox no
credential.

For local development, set `Orchestra__JobToken__SigningKey` in `.env` (see `.env.example`).
Without it the API starts, warns, and mints no tokens.

### Not yet configured anywhere

- `Orchestra:Tenancy:CentralConfigRepoUrl` — unset means **no** team- or tenant-scope declaration is
  honoured anywhere, and only project-scope declarations from target repos take effect. That is the
  safe default, but it means tenant-wide agents cannot be declared until someone sets it. It is a
  single deployment-wide value today; **phase 7 must make it per-tenant** or every tenant on the
  shared host shares one authority-declaring repo.
- `Orchestra:Governance:EstimatedJobCostUsd` — defaults to $0.50, deliberately conservative and
  explicitly unvalidated. Under-estimating re-opens the concurrent-overshoot hole the term exists to
  close.
- Free-tier cap defaults (`SpendLimits` rows) — none are seeded, so **no budget cap is enforced
  until someone creates limits**. The enforcement path is live and tested; it simply has nothing to
  enforce yet. §7 of `HANDOFF-access-control.md` lists this as a product call.

---

## 6. Working notes

- **Commit with `--no-gpg-sign`** — GPG hangs in this repo.
- Nothing is pushed. Pushing to `main` auto-deploys (paths filter `src/**`).
- Suites: `dotnet test tests/Orchestra.Shared.Tests`; `bun test` in Worker/AgentClient/Cli/Harness;
  `bun run typecheck` **and** `bun run bundle` in Web.
- Run `scripts/generate-api-types.sh` after any DTO change, and **verify the new fields actually
  appear** in `api-types.ts` — a phase-3 agent updated the C# and the OpenAPI doc but not the
  contract, and nothing failed.

### On delegating this

Phase 4 was built without subagents, because the phase-4 handoff was right that a confident wrong
answer in token minting or capability evaluation becomes a security bug rather than a compile error.
Two defects found during self-review would have passed every test: the Key Vault ordering bug above,
and the Processor's missing DI registrations. Neither was visible in the diff of the file being
edited — both required asking "what else calls this?"

The end-to-end verification in §1 is worth repeating for phase 5. Unit tests confirmed the
authorization logic; only a real request against a real database proved the auth *wiring* resolved
at all.
