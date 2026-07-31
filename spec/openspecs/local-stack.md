# OpenSpec: Local stack — a production-shaped Orchestra on one machine

**Status:** 🔵 Proposed (2026-07-31)
**Owner:** Orchestra platform
**Date:** 2026-07-31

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
| No web service | The portal — where phases 1–6 are meant to become visible — is not in the stack at all |
| No worker image build | `Worker__Image: orchestra-worker` refers to an image the compose file never builds |
| No seed beyond the baseline | The first principal to authenticate becomes the tenant's owner (ADR-18 decision 5), so "who owns this" depends on request order |

### The regression surface is now large and untested together

The last few days changed the data layer (every read carries an `AccessScope` and row-level predicates), the identity path (JIT provisioning now writes team membership in the provisioning transaction), and the API surface (six new endpoint groups). Each is unit-tested and the authorization boundary is verified. What is **not** verified is the combination that actually constitutes the product: a human creates a session, a sandbox provisions, a worker attaches, an agent takes a turn, events flow through Service Bus to the Processor, the Processor writes back under a `System` scope, and the human reads the transcript.

That path crosses every component and every one of them was touched. It is exactly the path a local stack exists to exercise.

### Deploying to Azure to find out is the expensive option

Standing up a second Azure resource group is a legitimate way to regression-test without disturbing the existing deployment, and it is the only way to test the parts that are genuinely Azure (ACA Sandboxes, managed identity, Key Vault, Foundry). But as the *primary* loop it is slow, costs money per iteration, needs secrets provisioned before anything runs, and puts a deploy between a code change and a result. It should be the **final gate**, not the development loop.

## Goals

1. `docker compose up` yields a working Orchestra: API, Processor, web portal, database, messaging, storage, and a sandbox provider — with no Azure account and no secrets.
2. The stack is **seeded deterministically**: a known tenant, a known team, and known users whose identities do not depend on who authenticates first.
3. A scripted end-to-end regression runs against it, covering the full job and session lifecycle rather than the authorization boundary alone.
4. Divergences from production are **enumerated and justified in one place**, so "works locally" carries a known, bounded meaning.
5. The stack is exercised by CI, so it cannot drift silently again.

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

### Determinstic seeding

A `local-seed` service runs after migration and before the API accepts traffic, creating a fixed tenant, a fixed team, and a fixed set of principals with fixed ids and roles — an owner, an admin, a plain member, and a principal on no team at all. That last one matters: phase 6's tests learned the hard way that "a user with no team" is the control case that makes every "and nobody else" assertion mean something, and it is easy to have no such user by accident.

Seeding must be idempotent and must run through the same code paths as production where possible, so that seeding cannot become a way to create states the product cannot.

### The regression script

`scripts/verify-local-stack.sh`, structured as the existing phase-6 verification is — numbered sections, one assertion per line, a pass/fail tally, honest about what it cannot prove. It should cover at minimum:

1. Health, migration applied once, DI graph builds for API *and* Processor.
2. The full access-control walkthrough (fold in `verify-access-control-phase6.sh` rather than duplicating it).
3. A job from creation through sandbox provisioning, worker attach, an agent turn, event flow through Service Bus, Processor handling, and terminal status.
4. A remote session: create, attach, follow-up, event replay, end.
5. Governance: a spend limit that refuses with `429`; a capability the job token lacks refusing with `403`.
6. Multi-tenancy: two tenants, cross-tenant reads returning `404`.

Sections 3–5 are the ones nothing currently covers.

### Divergence register

A table in this spec, kept current, listing every place local behaviour differs from production and what that means for confidence. The Processor's `Host.CreateApplicationBuilder` not enabling `ValidateScopes` is already a live example: a captive dependency that Development-mode validation would reject starts fine there, so the local stack does **not** prove the Processor's DI graph the way the API's does.

## Open questions

| # | Question | Notes |
|---|---|---|
| LQ-01 | **Local identity: header auth, or a real OIDC provider?** | Header auth (`LocalDevAuthGate`, debt D-6) exists and works, but it is a credential path guarded by a flag and it exercises none of the token validation, claim mapping, or `ITenantIdentityResolver` behaviour that production depends on. A containerised OIDC provider (Keycloak, Dex, or a mock OIDC server) would make the identity path real, let the seam be deleted, and cost a container. **Recommendation: do this, and treat it as the way D-6 gets paid.** |
| LQ-02 | Does the web portal join the compose stack, or stay on the Vite dev server? | Vite is the better inner loop; a built portal is what production serves. Possibly both, via a compose profile. |
| LQ-03 | Which parts of the regression run in CI? | The emulator stack is heavy. A plausible split: access-control and API-level sections on every PR, full lifecycle nightly. |
| LQ-04 | Is a second Azure resource group still wanted as a final gate? | It is the only way to test ACA Sandboxes, managed identity, Key Vault, and Foundry together. Cheaper to answer once the local stack has absorbed everything it can. |
| LQ-05 | How is the Foundry dependency handled for hermetic tests? | A canned-response fake keeps tests free and offline; real credentials stay opt-in for the paths that need a genuine model. |

## Relationship to the deploy path

`deploy.sh` and this stack are allowed to diverge and are reconciled by the divergence register rather than by shared tooling — attempting to share it would constrain both. The one hard rule they share is the database one: **DbUp journals by script name**, so `001_baseline.sql` applies only to a new or dropped database. Locally that is free, because the database is disposable and recreated on every `compose down -v`. In production it is the reason phases 1–6 cannot be deployed without a reset (ADR-16 §12, `HANDOFF.md` §5). A local stack that is always recreated from empty will therefore *never* reproduce the deployed-database migration problem, which is itself worth recording in the divergence register.

## Related docs

- [`../infra.md`](../infra.md) — production topology this stands in for
- [`access-control.md`](access-control.md) — what most of the untested regression surface is
- [`../decisions.md`](../decisions.md) — ADR-16 §12 (baseline reset), ADR-18 (phase-6 rules, and the local-dev auth seam)
- [`../../AGENTS.md`](../../AGENTS.md) — existing local run commands, including the worker image build
- [`datastore-service.md`](datastore-service.md) — the Turso gateway direction, which will change the persistence half of this stack
