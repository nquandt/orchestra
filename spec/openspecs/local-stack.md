# OpenSpec: Local stack — a production-shaped Orchestra on one machine

**Status:** 🟢 Delivered (2026-07-31)
**Owner:** Orchestra platform
**Date:** 2026-07-31
**Handoff:** [`handoffs/HANDOFF-local-stack.md`](../../handoffs/HANDOFF-local-stack.md)

> **Delivered.** `./dev.sh` yields a working Orchestra and `scripts/verify-local-stack.sh` passes
> **42/0/2** from a cold, empty database. The open questions below are answered in
> "Open questions (resolved)". The divergence register is filled in and is the definition of what
> "works locally" means.
>
> Running it found four bugs that had compiled and passed all 224 tests — including one that
> made every request 500 without an Azure account, and one that stopped an agent reading its own
> job. See the handoff.

## Summary

Orchestra has a `docker-compose.yaml` that stands up SQL Server, the Azure Service Bus emulator, Azurite, the API, and the Processor. It was last touched on **2026-07-17**. Access-control phases 1–6 landed between 2026-07-29 and 2026-07-31 and changed the schema, the authentication path, the DI graph, and every repository read. The compose stack has never run against any of it.

This spec makes the local stack a **first-class, maintained artifact**: one command brings up an Orchestra that is shaped like production, seeded with a known tenant and users, and exercisable end to end — so that a full regression is something you run, not something you reason about.

The immediate motivation is concrete. Six phases of access control are committed and unpushed, deploying them requires dropping the production database (ADR-16 §12), and the only end-to-end evidence today is `scripts/verify-access-control-phase6.sh` — which covers the authorization boundary against a hand-started API and stops at the sandbox. Nothing has exercised the worker, the Processor, Service Bus, or a real agent turn since the schema changed underneath them.

## Problem

### The stack drifted silently

Nothing fails when `docker-compose.yaml` goes stale, because nothing runs it in CI and no test depends on it. Concretely, as of today it is missing:

| Gap | Consequence |
|---|---|
| No `Orchestra__JobToken__SigningKey` | Phase 4 job tokens are never minted; sandboxes start with no `ORCA_TOKEN`, so no agent can call the API |
| No `Orchestra__LocalDev__AuthEnabled` | No way to authenticate as a human without Entra, so no human-facing rule is reachable |
| ~~No web service~~ | **This was wrong.** The API image builds and serves the SPA (`src/Orchestra.Api/Dockerfile` runs `bun run --cwd src/Orchestra.Web build`), so the portal was in the stack all along at `:5013`. No web service was added. See LQ-02 |
| No worker image build | `Worker__Image: orchestra-worker` refers to an image the compose file never builds |
| No seed beyond the baseline | The first principal to authenticate becomes the tenant's owner (ADR-18 decision 5), so "who owns this" depends on request order |

### Three reasons it could never have completed a job

Found by reading, before anything was run. None of them produces a failure until you execute the path:

| Gap | Consequence |
|---|---|
| **Neither the API nor the Processor image contained a `docker` client**, while both were configured `Sandbox__Provider: docker` | Every provision failed at `Process.Start("docker")` with "No such file or directory". This is the single biggest reason the stack had never provisioned a sandbox |
| **Worker containers had no route to the compose network** | They are started against the *host* daemon through the mounted `docker.sock`, so they landed on the default bridge and could not resolve `api` or `servicebus-emulator` — the hostnames in their own `ORCA_API_URL` and `SERVICE_BUS_CONNECTION` |
| **`dev.sh` built the worker image with `src` as the build context**, but that Dockerfile requires the repo root | It had been failing since it was written |

### The regression surface is now large and untested together

The last few days changed the data layer (every read carries an `AccessScope` and row-level predicates), the identity path (JIT provisioning now writes team membership in the provisioning transaction), and the API surface (six new endpoint groups). Each is unit-tested and the authorization boundary is verified. What is **not** verified is the combination that actually constitutes the product: a human creates a session, a sandbox provisions, a worker attaches, an agent takes a turn, events flow through Service Bus to the Processor, the Processor writes back under a `System` scope, and the human reads the transcript.

That path crosses every component and every one of them was touched. It is exactly the path a local stack exists to exercise.

### Deploying to Azure to find out is the expensive option

Standing up a second Azure resource group is a legitimate way to regression-test without disturbing the existing deployment, and it is the only way to test the parts that are genuinely Azure (ACA Sandboxes, managed identity, Key Vault, Foundry). But as the *primary* loop it is slow, costs money per iteration, needs secrets provisioned before anything runs, and puts a deploy between a code change and a result. It should be the **final gate**, not the development loop.

## Goals

1. ✅ `docker compose up` yields a working Orchestra: API, Processor, web portal, database, messaging, storage, and a sandbox provider — with no Azure account and no secrets.
2. ✅ The stack is **seeded deterministically**: a known tenant, a known team, and known users whose identities do not depend on who authenticates first.
3. ✅ A scripted end-to-end regression runs against it, covering the full job and session lifecycle rather than the authorization boundary alone.
4. ✅ Divergences from production are **enumerated and justified in one place**, so "works locally" carries a known, bounded meaning.
5. ⚠️ **The stack is exercised by CI, so it cannot drift silently again.** Written (`.github/workflows/local-stack.yml`) and lint-clean, but **never actually run** — nothing is pushed, and CI triggers only on `pull_request`. It is the one deliverable here whose verification requires a push, so treat it as unproven until a PR runs it green once.

## Non-goals

- **Emulating Azure Container Apps Sandboxes.** The `DockerSandboxService` already exists and is the local provider. Hypervisor-isolated sandboxes are a production property; locally, containers are the substitute and the isolation difference is a documented divergence, not a bug to fix.
- **Replacing the Azure deployment as the release target.** This is the development and regression loop, not a supported way to run Orchestra for real users.
- **A local model.** Agent turns need a real model endpoint. Foundry credentials stay a per-developer input, with a canned-response fake for tests that must not spend money or need the network.
- **Reimplementing `deploy.sh`.** The two paths are allowed to differ; they are reconciled by the divergence table, not by shared tooling.

## Design

### Component map

| Production | Local | Fidelity |
|---|---|---|
| Azure SQL | `mcr.microsoft.com/mssql/server:2022-latest` | **High** — same engine family; DbUp applies the same baseline |
| Azure Service Bus | `mcr.microsoft.com/azure-messaging/servicebus-emulator` (+ SQL Edge) | **High** — same SDK and wire protocol; queues declared in `docker/servicebus/Config.json` |
| Azure Blob Storage | Azurite | **High** — same SDK |
| Azure Key Vault | `.env` / user-secrets | **Medium** — the API already skips Key Vault when unconfigured; secret *rotation* behaviour is untestable locally |
| Entra ID | Local-dev header auth (`LocalDevAuthGate`) | **Low** — see the open question below; this is the weakest link |
| ACA Sandboxes | `DockerSandboxService` | **Medium** — same lifecycle, no hypervisor isolation, no per-sandbox quota |
| Azure AI Foundry | Real endpoint, or a canned-response fake | **Varies** — real credentials give high fidelity; the fake makes tests hermetic |

The first three are genuine emulators of the same services, which is what makes this worth building: the majority of the messaging and persistence surface is exercised for real.

### Deterministic seeding

`scripts/seed-local-stack.sh`, run as the `seed` compose service. The baseline migration already seeds
the tenant, its default team and the `Unscoped` project; what it deliberately does not seed is any
human, because ADR-18 decision 5 makes the first principal to authenticate the owner of the default
team. Without a seed, "who owns this tenant" depends on who happens to make the first request.

Four fixed identity-provider subjects: `local-owner` (authenticates **first**, and is therefore the
default team's owner), `local-admin` (promoted through the real endpoint), `local-member`, and
`local-outsider` — who authenticates, then is **removed** from the default team.

That last one is the control case phase 6 learned to insist on. Every "and nobody else can see it"
assertion is vacuous without a principal genuinely on no team, because the SQL predicates run `EXISTS`
against `TeamMembers` and ignore what a scope *claims* (ADR-18 decision 3). JIT provisioning always
joins the default team, so the only product-reachable way to obtain a team-less principal is to
authenticate and then be removed.

**Everything goes through the product's own paths** — JIT provisioning via `GET /api/me`, then the real
team-membership endpoints with their real authority checks. Nothing is inserted directly. That is a
constraint rather than a preference: a seeder with database access can create states the product cannot
reach, and the regression would then be verifying a fiction.

The one consequence: seeding runs **after** the API accepts traffic, not before, because JIT
provisioning *is* the creation path. Idempotent — a re-run against a seeded database is a no-op.

### The regression script

`scripts/verify-local-stack.sh`, structured as the existing phase-6 verification is — numbered sections, one assertion per line, a pass/fail tally, honest about what it cannot prove. It should cover at minimum:

1. Health, migration applied once, DI graph builds for API *and* Processor.
2. The full access-control walkthrough (fold in `verify-access-control-phase6.sh` rather than duplicating it).
3. A job from creation through sandbox provisioning, worker attach, an agent turn, event flow through Service Bus, Processor handling, and terminal status.
4. A remote session: create, attach, follow-up, event replay, end.
5. Governance: a spend limit that refuses with `429`; a capability the job token lacks refusing with `403`.
6. Multi-tenancy: two tenants, cross-tenant reads returning `404`.

**As built** (`42 passed, 0 failed, 2 skipped` from a cold database), the sections map as:

| Spec section | Built as | State |
|---|---|---|
| 1. Health, migration once, DI graphs | §0 | Done. Migration-applied-once is asserted against `SchemaVersions`. The Processor's DI graph is explicitly *not* proven — **D-L3** |
| 2. Access-control walkthrough | §1 | Done, folded in rather than duplicated, and extended with the team-less outsider and the global event feed |
| 3. Job lifecycle | §2 | Done: create → provision → token delivered to the sandbox → token accepted → events through Service Bus → Processor → database. Terminal status needs a model (**D-L8**) |
| 4. Session lifecycle | §3 | Done end to end: create → provision → attach → follow-up → replay → end |
| 5. Governance | §4 | Done: principal-scoped 429, **team**-scoped 429, and `pr.merge` default-deny asserted with a *real* job token |
| 6. Multi-tenancy | §5 | **SKIP** — not drivable locally, see **D-L2** |

Sections 3–5 were the ones nothing covered before this work; all three now run. Section 6 is the one
the local stack structurally cannot do.

The script reports **SKIP** distinctly from PASS, and its header lists what a green run does not prove.
That distinction is load-bearing: an assertion that quietly degrades to PASS when its dependency is
missing is worse than no assertion, because it reports confidence it did not earn.

### The git fixture

`docker/git-fixture/entrypoint.sh` serves one seeded bare repository over `git://`, so the job
lifecycle runs with no network and no credentials. It is unauthenticated on purpose: the credential
path is a production concern the local stack does not attempt to prove, and a fake PAT would only test
the fake (**D-L7**).

### Divergence register

Every place local behaviour differs from production, and what that costs in confidence. **This table is
the definition of what a green `verify-local-stack.sh` means.** Keep it current; an unlisted divergence
is a claim the stack is silently over-promising.

| # | Divergence | What it costs | Covered instead by |
|---|---|---|---|
| D-L1 | **Identity is the Development-only header seam**, not a real issuer (LQ-01, debt D-6) | No token signature, issuer, audience or lifetime validation; no claim mapping from a real IdP; no `dedicated`-mode tenant pinning | Nothing locally. **Azure gate.** Claim *shape* is exercised: the handler emits the exact claims `EntraTenantIdentityResolver` reads, so the resolver, JIT provisioning and team-join run unmodified |
| D-L2 | **One tenant only.** Header auth emits no tenant claim, so every local principal resolves to the seed tenant via the `DefaultTenantId` fallback (debt D-2) | Cross-tenant isolation is not exercised at the endpoint layer — the headline claim of ADR-16 | `PermissionRuleTests` at the data layer against a real database, which is where the tenant predicate lives. **Azure gate** for the endpoint layer |
| D-L3 | **The Processor's DI graph is not scope-validated.** `Host.CreateApplicationBuilder` does not enable `ValidateOnBuild`/`ValidateScopes` the way the API's `WebApplication.CreateBuilder` does in Development | A captive dependency starts fine here and would be rejected in the API. The known live example is `JobPullRequestService` (singleton consuming scoped `JobProjectService`) | Nothing. The stack proves the Processor *runs*, not that its graph is correct |
| D-L4 | **Sandboxes are Docker containers**, not hypervisor-isolated ACA Sandboxes | No isolation boundary, no per-sandbox quota, no ACA lifecycle semantics | **Azure gate.** Deliberate non-goal |
| D-L5 | **The API and Processor images carry a `docker` client** (`INSTALL_DOCKER_CLI=true`) that the deployed images do not | The local images are not byte-identical to production. Chosen over the alternative: shipping a client that can reach a docker socket into the deployed image | The build arg defaults to `false` and `deploy.sh` never passes it |
| D-L6 | **The database is always recreated from empty** | DbUp journals by script name, so `001_baseline.sql` always applies cleanly here. The local stack therefore **can never reproduce** the deployed-database migration problem that forces a production reset (ADR-16 §12, `HANDOFF.md` §4) | Nothing, by construction. This is the divergence that most matters and is least fixable |
| D-L7 | **The git fixture is unauthenticated `git://`** | The credential path — PATs, the per-URL credential helper, credential resolution failure modes — is not exercised. A fake PAT would only test the fake | **Azure gate** |
| D-L8 | **No model unless `FOUNDRY_*` is set.** Without it the worker attaches, emits events, and exits without completing a turn | Terminal job status and real agent tool loops are unproven; those assertions report SKIP, never PASS | Real credentials opt-in (LQ-05); `ScriptedProvider` for hermetic agent tests |
| D-L9 | **Key Vault is `.env`** | Secret *rotation* is untestable, including the job-token key rotation that invalidates every unexpired agent token | **Azure gate** |
| D-L10 | **`SpendLimitEnforcer` has no unit tests** — it lives in `Orchestra.Api`, which `Orchestra.Shared.Tests` does not reference | Two governance bugs fixed in this work are pinned only by `verify-local-stack.sh`, not by `dotnet test` | Recommended fix: move it to `Orchestra.Orchestration`. It is business logic, not HTTP concerns, and is misplaced |
| D-L11 | **`SandboxInfo.Host` is hardcoded `"localhost"`** by `DockerSandboxService`, which is wrong from inside the API container | Currently inert — `Job.ContainerHost` is stored and never used to address the shim; commands travel by Service Bus. It is a latent trap for anyone who starts using it | Nothing. Noted so it is not discovered the hard way |

## Open questions (resolved)

| # | Question | Resolution |
|---|---|---|
| LQ-01 | **Local identity: header auth, or a real OIDC provider?** | **Header auth stays.** This overrules the recommendation this spec originally carried. Three reasons. (a) The claim-mapping half is *already* exercised — `LocalDevAuthenticationHandler` emits the exact claims `EntraTenantIdentityResolver` reads, so the resolver, JIT provisioning, tenant resolution and team-join all run unmodified; what OIDC would add is JWT validation, which is `Microsoft.Identity.Web` library code and configuration, not Orchestra logic. (b) It could not be the production path anyway: production uses `AddMicrosoftIdentityWebApi`, with Entra-specific issuer validation and metadata discovery. Pointing that at Keycloak means either making Keycloak impersonate Entra's discovery document (a fiction) or registering a third JwtBearer scheme that only runs locally — *worse* than the seam we have, being a second Development-gated credential path proving a path production does not run. (c) It would pre-commit the vendor ADR-16 decision 13 deliberately defers. **D-6 stays open and stays phase 7's**, resolved by driving the walkthrough through WorkOS AuthKit's real test users. The cost is recorded as **D-L1** and **D-L2** and is on the Azure-gate list |
| LQ-02 | Does the web portal join the compose stack, or stay on the Vite dev server? | **Neither — the question was based on a false premise.** The API image already builds and serves the SPA, so the portal has always been in the stack at `:5013`, and that is exactly what production serves. Vite remains the inner loop for frontend work. No web service was added |
| LQ-03 | Which parts of the regression run in CI? | **All of it, in one job** — `.github/workflows/local-stack.yml`: nightly, on demand, and on any PR touching a file that defines the stack. The PR/nightly *split* this spec originally proposed was dropped after measuring where the time goes: the dominant cost is building the API image (a full SPA build), not the assertions, so a "fast subset" would have saved very little for a real loss of coverage. **Never verified by an actual run** — nothing is pushed, and CI only triggers on `pull_request`. It is lint-clean (`actionlint`) and every command in it was run by hand locally |
| LQ-04 | Is a second Azure resource group still wanted as a final gate? | **Yes.** The divergence register now says precisely what it must cover: **D-L1** (real identity), **D-L2** (cross-tenant at the endpoint layer), **D-L4** (ACA Sandboxes), **D-L7** (git credentials), **D-L9** (Key Vault and rotation), and **D-L6** — the migration path against a *non-empty* database, which no local stack can ever reproduce |
| LQ-05 | How is the Foundry dependency handled for hermetic tests? | **Opt-in real credentials.** Assertions needing a model report SKIP rather than PASS when `FOUNDRY_*` is unset, so a green run never silently means "the agent turn was not tested". A canned-response fake at the API boundary was not built; `ScriptedProvider` already covers hermetic agent scenarios at the harness level (**D-L8**) |

## Relationship to the deploy path

`deploy.sh` and this stack are allowed to diverge and are reconciled by the divergence register rather than by shared tooling — attempting to share it would constrain both. The one hard rule they share is the database one: **DbUp journals by script name**, so `001_baseline.sql` applies only to a new or dropped database. Locally that is free, because the database is disposable and recreated on every `compose down -v`. In production it is the reason phases 1–6 cannot be deployed without a reset (ADR-16 §12, `HANDOFF.md` §5). A local stack that is always recreated from empty will therefore *never* reproduce the deployed-database migration problem, which is itself worth recording in the divergence register.

## Related docs

- [`../infra.md`](../infra.md) — production topology this stands in for
- [`access-control.md`](access-control.md) — what most of the untested regression surface is
- [`../decisions.md`](../decisions.md) — ADR-16 §12 (baseline reset), ADR-18 (phase-6 rules, and the local-dev auth seam)
- [`../../AGENTS.md`](../../AGENTS.md) — existing local run commands, including the worker image build
- [`datastore-service.md`](datastore-service.md) — the Turso gateway direction, which will change the persistence half of this stack
