# HANDOFF — The local stack, and what running it found

**To:** whoever picks up Orchestra next
**Date:** 2026-07-31
**Spec of record:** [`spec/openspecs/local-stack.md`](../spec/openspecs/local-stack.md) — now 🟢 Delivered, and its **divergence register is the definition of what a green run means**
**Predecessors:** [`HANDOFF-access-control-phase7.md`](HANDOFF-access-control-phase7.md) — still live; phase 7 is unstarted and its §3 still applies in full
**State:** 21 commits on `main`, **none pushed**. See §5.

> The headline: the stack now runs, and running it found **four bugs that had compiled and passed
> all 224 tests**. One made every request return 500 without an Azure account. One stopped an agent
> from reading its own job. Two were governance controls that failed open. None would have been
> caught by review, and none by the unit tests.

---

## 1. What exists now

`./dev.sh` yields a working Orchestra with no Azure account and no secrets, and
`bash scripts/verify-local-stack.sh` reports **42 passed, 0 failed, 2 skipped** from a cold, empty
database. Verified by tearing the stack down with `compose down -v` and rebuilding from nothing.

`dotnet build Orchestra.slnx` clean. **226/226** `Orchestra.Shared.Tests` (was 224; +2 conformance).
The pre-existing Windows-only `git-env.test.ts` failure is unchanged and still not ours.

| Piece | What it is |
|---|---|
| `docker-compose.yaml` | Rewritten. SQL Server, Service Bus emulator (+SQL Edge), Azurite, a git fixture, the worker image build, API, Processor, seed — on **one** network |
| `scripts/seed-local-stack.sh` | Four fixed principals, created entirely through product paths |
| `scripts/verify-local-stack.sh` | The regression: six sections, honest SKIPs, a header saying what a green run does not prove |
| `docker/git-fixture/entrypoint.sh` | One seeded repo over `git://`, so the job lifecycle runs offline |
| `dev.sh` | Builds everything, brings it up, waits for the seed, prints it |

### The regression covers

Sections 3–5 of the spec's list — **the ones nothing covered before**:

- **Job lifecycle:** create → sandbox provisions → job-bound `ORCA_TOKEN` reaches the sandbox → the
  API accepts that token → events flow through Service Bus → the Processor writes back → the human
  reads them.
- **Session lifecycle:** create → provision → attach → follow-up → transcript replay → end. This one
  runs *fully*, including a real agent attach.
- **Governance:** a principal-scoped `429`, a **team**-scoped `429`, and `pr.merge` default-deny
  asserted with a **real** minted job token rather than a constructed one.

Plus the full phase-6 access-control walkthrough, folded in rather than duplicated, and extended with
the team-less outsider and the global event feed.

---

## 2. The four bugs

All four are fixed and committed. All four are the same shape: **they compiled, they passed every
test, and only execution revealed them** — exactly the pattern the phase-6 handoff warned about.

### 2.1 An unconfigured Entra made *every* request 500 — including anonymous ones

`Microsoft.Identity.Web` validates its options lazily and throws `IDW10106: The 'ClientId' option must
be provided` on first use. `AuthSetupExtensions` forwarded every tokenless request to that validator,
so with no Entra configuration the API started, reported unhealthy, and 500'd inside the
authentication middleware before reaching any handler — `/health` included.

**This made the spec's first goal impossible**: no Azure account, no secrets, no working stack.

Fixed by not forwarding to a validator that cannot possibly succeed. An unconfigured validator
authenticates nobody, so this removes no authority — it converts an unhandled exception into the 401
it should always have been.

### 2.2 An agent could not read its own job — the most serious

An agent's scope carries **no teams**, because its reach comes from `AgentGrants` rather than team
membership (ADR-16 decision 4). A human-created job defaults to **private** (ADR-16 decision 7, keyed
on `ActorType`), and private means creator-plus-shares. `ScopeSql.JobRead` therefore had **no branch
matching the agent at all**, and every sandbox running `orca job status`
(`src/Orchestra.Cli/src/lib/orca-commands.ts`) against a human-started job got a **404**.

This is a **regression introduced by phases 5–6** — before scoping, every read was unscoped and this
worked. It has never been deployed, so nothing in production is broken today. It would have broken on
the first autonomous job after the deploy.

Fixed in `ScopeSql`, not in a repository (ADR-18 decision 1). `AccessScope` gains `BoundJobId`, set
only by the new `AccessScope.ForAgent` from the token's **signed** `job_id` claim, and `JobRead` gains
a leading branch for it. `JobEventRead` inherits it by delegation.

**This is not a widening.** The credential already settles "may I read job X" — a sandbox cannot assert
an arbitrary job id, which is the entire point of ADR-16 decision 10. It grants exactly one row, never
a set. It is null for humans and `System` scopes, so the branch compares `Id` to `NULL` and is inert.
Two conformance tests pin both halves: only an agent scope can carry a binding, and a `System` job read
never references the parameter.

### 2.3 Team-scoped spend limits were silently inert

`SpendLimitEnforcer.CheckAsync` takes an optional `teamIds`. **Both call sites omitted it**, so
`ListApplicableAsync` saw an empty team list and skipped every `team`-scoped `SpendLimit`. The
parameter existed, the SQL handled it, nothing passed it, and nothing threw — the cap just never fired.

Fixed by defaulting to `scope.TeamIds` inside the enforcer, so a caller cannot disable team caps by
forgetting. (ADR-18 decision 3 is explicit that this is a check which does **not** run in SQL, which is
precisely what the scope's advisory `TeamIds` is retained for.)

### 2.4 A limit of `0` meant "unlimited"

Every cap tested `is > 0` — on columns that are all **nullable**, where `NULL` already means "unset".
So `0`, the value an operator sets to freeze a misbehaving agent, enforced nothing. A governance
control that failed open precisely as the setting got stricter.

Fixed to `is not null`.

---

## 3. What will bite you

The phase-7 handoff's §3 applies in full and is not repeated. These are new.

- **The API and Processor images contain a `docker` client only because compose asks for it.**
  `INSTALL_DOCKER_CLI` defaults to `false` and `deploy.sh` never passes it, so deployed images are
  unchanged. That is deliberate: production uses `AcaSandboxService` and has no docker socket, and
  shipping a client that can reach one would put a container-escape tool in the deployed image. **If
  you ever see local provisioning fail with "No such file or directory", this arg is why.**
- **`Orchestra__JobToken__SigningKey` must be identical on `api` and `processor`.** The Processor
  provisions most jobs, so it mints the tokens the API validates. A mismatch presents as every agent
  call returning 401, with nothing in either log naming the cause. Compose uses one YAML anchor so
  they cannot drift.
- **Worker containers run against the HOST daemon.** They are not compose services, so they only reach
  `api` and `servicebus-emulator` because `Sandbox__Docker__Network` puts them on the compose network.
  Rename the network and every sandbox goes deaf.
- **`docker ps` is a racy way to assert a job provisioned.** An autonomous worker exits as soon as its
  turn ends or fails, so polling for a *running* container reports "never provisioned" for a job that
  provisioned and finished. Assert on `Job.ContainerId`, which persists. Interactive sessions stay up
  on an idle timeout, which is why section 3 can still poll a live container.
- **The seed runs after the API is healthy, not before it accepts traffic.** JIT provisioning *is* the
  creation path, so it cannot be otherwise. Order is what makes it deterministic: `local-owner`
  authenticates first and therefore owns the default team (ADR-18 decision 5).
- **`local-outsider` is load-bearing.** It exists to be on no team. Every "and nobody else can see it"
  assertion is vacuous without it, because the predicates run `EXISTS` against `TeamMembers` and ignore
  what a scope claims. If a future change puts them back on a team, several assertions will keep
  passing and stop meaning anything.
- **SKIP is not PASS, and the script keeps them separate on purpose.** An assertion that quietly
  degrades to PASS when its dependency is missing reports confidence it did not earn.
- **`SpendLimitEnforcer` has no unit tests** — it lives in `Orchestra.Api`, which
  `Orchestra.Shared.Tests` does not reference. Two of the four bugs above are pinned **only** by
  `verify-local-stack.sh`. It is business logic, not HTTP concerns; moving it to
  `Orchestra.Orchestration` would let it be tested properly and is the recommended fix (**D-L10**).
- **`SandboxInfo.Host` is hardcoded `"localhost"`**, which is wrong from inside the API container.
  Currently inert — `Job.ContainerHost` is stored and never used to address the shim, since commands
  travel by Service Bus. It is a trap for whoever first tries to use it (**D-L11**).
- **The stack is not in CI**, so it can drift again exactly as it did before. See §4.

---

## 4. What I deliberately left

- **CI (LQ-03) is written but has never run.** `.github/workflows/local-stack.yml` — nightly, on
  demand, and on any PR touching a stack-defining file. It is `actionlint`-clean and every command in
  it was run by hand locally, but **CI triggers only on `pull_request` and nothing is pushed**, so it
  has never executed. It is the one deliverable here that cannot be verified without a push. Assume it
  needs one round of fixing.

  I dropped the PR/nightly *split* this spec originally proposed. The dominant cost is building the
  API image (a full SPA build), not the assertions, so a "fast subset" saves a couple of minutes for a
  real loss of coverage. One thorough run beats two partial ones.
- **A local OIDC provider (LQ-01).** Reasoning in the spec; the short version is that it could not be
  the production path without either faking Entra's discovery document or adding a third
  Development-only auth scheme, and it would pre-commit the vendor ADR-16 decision 13 defers. **D-6
  stays open and stays phase 7's.**
- **A canned-response Foundry fake (LQ-05).** Assertions needing a model SKIP instead. `ScriptedProvider`
  already covers hermetic agent scenarios at the harness level.
- **The `JobPullRequestService` captive dependency**, still unfixed and still starting fine for the
  reasons the phase-6 handoff gives. The local stack does not prove the Processor's DI graph (**D-L3**),
  so this stayed out of scope rather than being half-addressed.
- **`orca` subcommands for spend limits.** The regression inserts `SpendLimits` rows with `sqlcmd`
  because **there is no product path to create one** — they are reconciled from repo declarations, and
  none is seeded. That remains true and is flagged in `HANDOFF.md` §4 as a product call.

---

## 5. Deploying — unchanged, and still not mine to do

**Nothing is pushed. Pushing to `main` auto-deploys**, and deploying still requires dropping and
recreating the cloud database, for exactly the reason [`HANDOFF.md`](../HANDOFF.md) §4 gives. ADR-16 §12
sanctions the reset; it is still destructive and outward-facing, and it belongs to whoever owns the
environment.

One thing this work **changes about that decision**: bug 2.2 means that, before this branch, deploying
phases 1–6 would have broken every autonomous job on a human-created job — a 404 from the agent's own
job, presenting as jobs that provision and then do nothing useful. That is now fixed, and it is an
argument for deploying this branch rather than an earlier commit from it.

### What the local stack cannot prove — and therefore what an Azure gate must cover

This is the list to hand to whoever stands up the second resource group (LQ-04). Each maps to a
divergence-register entry:

| Must be covered in Azure | Why local cannot |
|---|---|
| **Real identity end to end** — token signature, issuer, audience, lifetime, claim mapping from Entra, and `dedicated`-mode tenant pinning | Local auth is the Development-only header seam (**D-L1**) |
| **Cross-tenant isolation at the endpoint layer** — two tenants, cross-tenant reads returning 404 | Header auth emits no tenant claim, so every local principal lands in the seed tenant (**D-L2**). Covered at the data layer only, by `PermissionRuleTests` |
| **ACA Sandboxes** — hypervisor isolation, per-sandbox quota, ACA lifecycle | Local sandboxes are plain containers (**D-L4**) |
| **Managed identity and Key Vault**, including job-token key **rotation** | Secrets come from `.env`; rotation is untestable (**D-L9**) |
| **Git credentials** — PATs, the per-URL credential helper, resolution failures | The fixture is unauthenticated `git://` (**D-L7**) |
| **A real Foundry model** completing an agent turn to terminal status | Needs credentials; assertions SKIP without them (**D-L8**) |
| **Migration against a NON-EMPTY database** | The local database is always recreated from empty, so DbUp's journal-by-script-name behaviour never bites here. **This is the divergence that matters most and is the least fixable** (**D-L6**) — and it is exactly the failure mode that forces the production reset |
| **The Processor's DI graph** | `Host.CreateApplicationBuilder` does not enable `ValidateScopes` (**D-L3**) |

The first two are the ones I would not deploy without. Everything else on that list degrades to a
known, bounded risk; identity and tenant isolation do not.

---

## 6. Working notes

- **Commit with `--no-gpg-sign`** — GPG hangs in this repo.
- Suites: `dotnet test tests/Orchestra.Shared.Tests` (**226**); `bun test` in Worker/AgentClient/Cli/
  Harness; `bun run typecheck` **and** `bun run bundle` in Web.
- The full loop from scratch:
  ```bash
  docker compose down -v
  ./dev.sh
  bash scripts/verify-local-stack.sh    # expect 42 passed, 0 failed, 2 skipped
  ```
- Authenticate as a seeded human with `-H "X-Local-Dev-Subject: local-owner"` (or `local-admin`,
  `local-member`, `local-outsider`).
- **Read the divergence register before trusting a green run.** "Works locally" now has a bounded
  meaning, and the bound is that table.

### On delegating this

The four bugs in §2 were found by *running the thing*, not by reading it — and I had read all of these
files carefully first. Three of them are in code that six phases of work had already reviewed. The
lesson the phase-6 handoff drew still holds and got stronger: if you delegate the mechanical part,
**run the end-to-end check yourself**, and be suspicious specifically of controls that fail open —
a cap that never fires and a predicate with a missing branch both look exactly like working code.
