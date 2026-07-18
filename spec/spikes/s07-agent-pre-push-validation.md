# Spike S-07: Agent Pre-Push Build/Test Validation

**Date:** 2026-07-03  
**Status:** 🟢 Strategy agreed — ready for phased implementation  
**Motivation:** PR #16 shipped compile errors (`Program.cs` brace bug, JS object syntax in C#). GitHub Actions caught them after push; the job had already completed.

> **Implementation note (2026-07-17):** The worker **pushes at `agent_end` before shutdown pre-push validate** so commits survive validation failure or sandbox exit. Validation still gates job success and auto-PR. Startup validate on a clean checkout was removed. Docker in sandboxes is implemented (S-08). Canonical architecture: [sandbox-validation-architecture.md](../sandbox-validation-architecture.md). This spike's "validate before push" hook ordering is **superseded** for durability — see that doc.

---

## Problem

Orchestra agents edit the cloned repo and auto-push on completion. There is no deterministic gate today that mirrors CI before the branch lands on GitHub. Prompt-only guidance ("run build before finishing") is unreliable.

We want: **enforce the repo's quality bar before push**, across many projects of different shapes and sizes, **without requiring Docker inside ACA sandboxes**.

---

## Core principle: one pipeline contract, many executors

Teams define **how software is built and verified** once, in the repo. Orchestra (and any CI provider) **executes** that definition on different runtimes — agent sandbox, GitHub Actions today, Orchestra Pipelines tomorrow.

The contract is a **portable pipeline spec**, not a validation script or a GHA workflow. Executors differ only in **which execution context** they support and **which triggers** they honor.

```
┌──────────────────────────────────────────────────────────────────────────┐
│  Customer repo — single source of truth                                  │
│  .orchestra/pipeline.yaml                                                │
│  (workflows, steps, capabilities, contexts, triggers)                    │
└───────────────────────────────┬──────────────────────────────────────────┘
                                │
              ┌─────────────────┼─────────────────┬─────────────────────┐
              ▼                 ▼                 ▼                     ▼
        Agent sandbox     GitHub Actions    Orchestra Pipelines    Local dev
        (pre-push L1)     (adapter L2)      (native L2+, future)   (orca pipeline run)
        context: sandbox  context: ci       context: ci | deploy
```

**Design constraint for v1:** Every field we add to the contract must be meaningful to **at least two** executors (sandbox + CI adapter). If it is GHA-specific, it belongs in the adapter layer, not the contract.

Platform responsibilities:

1. **Discover** the contract (`.orchestra/pipeline.yaml`, fallbacks)
2. **Resolve** workflow + context + capabilities for the current trigger
3. **Provision** missing capabilities on the runtime (`orca pipeline provision` at worker bootstrap; CI setup steps on runners) — **separate from validate**
4. **Execute** steps through a shared runner library (`@orchestra/pipeline` — workspace + JSR publish; see CI distribution)
5. **Report** unified events (`pipeline.step.start`, etc.) regardless of executor

---

## Sandbox constraints (hard limits)

| Capability | GHA `ubuntu-latest` | ACA sandbox worker today |
|------------|---------------------|--------------------------|
| Docker daemon | ✅ | ❌ |
| Testcontainers | ✅ | ❌ |
| `docker build` smoke tests | ✅ | ❌ |
| Arbitrary SDK install at runtime | N/A | ✅ (via bootstrap, cached in scratch) |
| Network (NuGet, npm, apt) | ✅ | ✅ (egress allowed) |

**Implication:** Pre-push validation is **capability-bounded**. Full CI parity including containerized tests remains on the remote CI provider. That is acceptable — merge gates already require green CI; our goal is to **stop obvious breakage before push**, not replicate every CI job locally.

---

## Tiered enforcement model

Three tiers, all optional per repo but composable:

| Tier | When | Where | Catches | Blocks push? |
|------|------|-------|---------|--------------|
| **L0 — Agent hint** | During session | Agent prompt / AGENTS.md | Nothing reliably | No |
| **L1 — Pre-push sync** | `gracefulShutdown`, before `pushBranchIfChanged` | Worker sandbox | Compile, lint, fast unit tests | Yes (default) |
| **L2 — Remote CI** | After push | GHA / ADO Pipelines | Testcontainers, e2e, deploy | No (merge gate) |
| **L3 — Post-push watch** | After push, async | Worker or Processor | CI failure on branch | No — alerts / reopens task |

**L1 is the primary new work.** L2 already exists for repos with CI. L3 is optional follow-up for task-linked jobs where CI failure should reopen work.

PR #16 would have been caught at **L1** (compile). Testcontainers regressions remain **L2** until sandboxes gain Docker (unlikely) or repos split fast/slow test profiles.

---

## Pipeline contract (`.orchestra/pipeline.yaml`)

Preferred explicit config. Lives in the **repo** (committed), not Orchestra scratch. Versioned schema (`version: 1`) so we can evolve without breaking repos.

`validate` is a **workflow name**, not the file name — the same file can later hold `deploy`, `release`, `e2e`, etc.

```yaml
# .orchestra/pipeline.yaml
version: 1

# Capability catalog — declarative tools this repo may need.
# Executors install/provide these per context (see Capability provisioning).
capabilities:
  bun: {}
  dotnet: { version: "10" }
  docker: {}          # available in ci context only

# Execution contexts — what each runtime can offer.
# Steps declare `needs:` against this set; runner skips or fails steps
# when the active context lacks a required capability.
contexts:
  sandbox:
    provides: [bun, dotnet]
    env:
      ORCHESTRA_SKIP_DOCKER: "1"
  ci:
    provides: [bun, dotnet, docker]
    env:
      ORCHESTRA_SKIP_DOCKER: "0"
  # Future: deploy context on Orchestra Pipelines runners
  # deploy:
  #   provides: [bun, dotnet, docker, azure-cli]

workflows:
  validate:
    description: Build + test — same bar for agents and CI
    context: auto          # sandbox trigger → sandbox; pull_request → ci

    triggers:
      pre-push:
        mode: strict       # strict | warn | skip — agent sandbox only
        paths:
          include: ["**/*"]
          exclude: ["docs/**", "*.md", "spec/**"]
          # When diff touches only excluded paths, skip workflow entirely
          variants:
            - paths: ["src/Orchestra.Web/**"]
              use: validate-frontend

      pull_request: {}     # CI adapter / Orchestra Pipelines
      # Future triggers: push, schedule, workflow_dispatch, deploy

    steps:
      - id: install-js
        run: bun install
        needs: [bun]

      - id: restore
        run: dotnet restore src/Orchestra.AppHost/Orchestra.AppHost.csproj
        needs: [dotnet]

      - id: build
        run: dotnet build src/Orchestra.AppHost/Orchestra.AppHost.csproj -c Debug --no-restore
        needs: [dotnet]

      - id: test
        run: dotnet test tests/Orchestra.Shared.Tests/Orchestra.Shared.Tests.csproj -c Debug --no-build
        needs: [dotnet]
        # Step runs everywhere; tests skip Docker fixtures when env says so.
        # Alternative: needs: [docker] → auto-skipped in sandbox context.

  validate-frontend:
    triggers:
      pre-push: { mode: strict }
    steps:
      - run: bun install
        needs: [bun]
      - run: bun run build
        working-directory: src/Orchestra.Web
        needs: [bun]

  validate-docs:
    steps: []              # explicit no-op workflow
```

**Step model (executor-agnostic primitives):**

| Field | Purpose |
|-------|---------|
| `id` | Stable name for `needs:` DAG edges and cache keys |
| `run` | Shell command (primary v1 primitive) |
| `needs` | Capability names **or** step ids (DAG) |
| `working-directory` | Relative to repo root |
| `env` | Step-local env overrides |
| `if` | Condition expression (future — path diff, branch, context) |
| `timeout` | Per-step ceiling |

**Design rules:**

- **Contexts, not forks** — same `validate` workflow everywhere; sandbox and CI differ by `context.provides` and `context.env`, not duplicate step lists.
- **`needs: [docker]`** — step skipped (with log) in sandbox; runs in CI. Prefer over env hacks where possible; env remains for test-framework-level skips (Testcontainers traits).
- **`triggers.pre-push.mode`** — agent-only enforcement semantics; CI triggers ignore `mode`.
- **No executor-specific YAML** — no `runs-on:`, `uses: actions/checkout`. Adapters translate triggers to their native format.
- **Thin shell escape hatch** — `scripts/validate.sh` may call `orca pipeline run validate` for repos that want a one-liner in GHA during migration.

**Fallback when no contract exists** — see Discovery chain below.

### Unified entry point (all executors)

```bash
# Local, sandbox pre-push, GHA step, future Orchestra Pipelines worker
orca pipeline run validate [--context sandbox|ci|auto] [--dry-run]
```

One runner implementation (`@orchestra/pipeline`, TypeScript/Bun):

1. Load `.orchestra/pipeline.yaml`
2. Resolve `context` (`auto` → sandbox in worker, ci in GHA)
3. Provision `capabilities` missing from runtime
4. Topological sort steps by `needs`
5. Execute, stream events, return exit code

GHA adapter (v1 — `bunx`, no custom Action):

```yaml
# .github/workflows/ci-pr.yml
jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
      - uses: actions/setup-dotnet@v4
        with: { dotnet-version: "10.0.x" }
      # Pin version once published to JSR
      - run: bunx --bun @jsr/orchestra__pipeline@0.1.0 run validate --context ci
```

**Dogfood (this repo, before JSR publish):** `./orca pipeline run validate --context ci` or `scripts/validate.sh` after root `bun install`.

GHA needs a one-line `.npmrc` (or commit it in repo) so Bun resolves the JSR npm-compat scope:

```yaml
- run: echo '@jsr:registry=https://npm.jsr.io' >> .npmrc
```

Long term: Orchestra Pipelines runners predeclare `context: ci` capabilities. Until then, GHA still runs `setup-dotnet` / `setup-bun` for capabilities the runner doesn't bundle; **steps** come only from `pipeline.yaml`.

---

## CI distribution (GHA + JSR)

**v1 decision:** No custom GitHub Action. GHA invokes the runner via **`bunx`** against a package published to **[JSR](https://jsr.io)** under the **`@orchestra`** scope (available on JSR; the `orchestra` npm org is not).

### Why JSR over npm

| | JSR `@orchestra/*` | npm `@nquandt/*` |
|--|-------------------|------------------|
| Scope name | Matches monorepo `@orchestra/*` | Personal fallback |
| Publish from GHA | **OIDC — no token secret** (`npx jsr publish`) | Requires `NPM_TOKEN` |
| Bun / TypeScript | First-class; publish TS source | Works via bundling |
| `bunx` in CI | Via `@jsr/orchestra__pipeline` compat layer | Direct `@nquandt/...` |

**Primary publish target: JSR.** Optional npm mirror under `@nquandt/*` only if a consumer cannot use JSR.

### Package naming

| Monorepo workspace | JSR published | GHA `bunx` (npm compat) |
|--------------------|---------------|-------------------------|
| `@orchestra/pipeline` | `@orchestra/pipeline` | `@jsr/orchestra__pipeline@<ver>` |
| `@orchestra/cli` | `@orchestra/cli` (later, optional) | `@jsr/orchestra__cli@<ver>` |

JSR maps `@orchestra/pipeline` → npm-compat name `@jsr/orchestra__pipeline` (`/` → `__`). See [JSR npm compatibility](https://jsr.io/docs/npm-compatibility).

**CI should use `@orchestra/pipeline`**, not the full `orca` CLI — pipeline execution is local-only (no API token, no `@orchestra/agent` deps).

### Package layout (monorepo)

```
src/Orchestra.Pipeline/
  package.json          # "name": "@orchestra/pipeline"
  jsr.json              # name, version, exports, bin
  bin/cli.ts            # `run`, `dry-run` subcommands
src/Orchestra.Cli/      # depends on workspace @orchestra/pipeline; adds task/job/git
```

Worker sandbox and local `./orca` call the workspace package. GHA calls the JSR-published artifact.

### Publish workflow (in this repo)

**Status:** Package claimed on JSR; scaffold at `src/Orchestra.Pipeline/`; workflow [`.github/workflows/publish-jsr.yml`](../../.github/workflows/publish-jsr.yml). **Blocked on [public-ification cleanup](TODO-public-ification.md)** (public GitHub repo + secret/infra scrub).

1. Link this GitHub repository to `@orchestra/pipeline` on [jsr.io/@orchestra/pipeline](https://jsr.io/@orchestra/pipeline) (package settings → GitHub repository).
2. Bump `"version"` in `jsr.json` and `package.json`.
3. Commit, push tag `pipeline-v<version>` (e.g. `pipeline-v0.1.0`), or run **Publish JSR** workflow manually.

JSR OIDC publish — no `JSR_TOKEN` secret when repo is linked.

### Why not a GitHub Action (for now)

- `bunx` + pinned JSR version is enough
- Action would wrap the same JSR package anyway
- Revisit if customers want zero `.npmrc` setup

### GHA vs sandbox vs local

| Runtime | How runner is invoked |
|---------|----------------------|
| Agent sandbox | `orca pipeline run` (CLI in worker image, workspace dep) |
| Local dev | `./orca pipeline run` (repo root launcher) |
| GHA | `.npmrc` + `bunx --bun @jsr/orchestra__pipeline@<ver> run validate --context ci` |
| Future Orchestra Pipelines | native executor, same `@orchestra/pipeline` library |

`scripts/validate.sh` should delegate to whichever is available:

```bash
#!/usr/bin/env bash
set -euo pipefail
CTX="${ORCHESTRA_PIPELINE_CONTEXT:-auto}"
if command -v orca >/dev/null 2>&1; then
  exec orca pipeline run validate --context "$CTX" "$@"
fi
if command -v bun >/dev/null 2>&1; then
  # JSR npm-compat; .npmrc in repo root should set @jsr:registry
  exec bunx --bun @jsr/orchestra__pipeline run validate --context "$CTX" "$@"
fi
echo "Need orca or bun" >&2; exit 1
```

---

## Discovery & resolution chain

When a job starts, the worker resolves the pipeline contract in order:

```
1. Project override (Orchestra DB — see Platform config)
2. .orchestra/pipeline.yaml
3. .orchestra/validate.yaml          ← deprecated alias; same schema, v1 compat
4. scripts/validate.sh               ← thin wrapper expected to call orca pipeline run
5. Makefile target `validate` or `ci`
6. package.json scripts: "validate" → "test" → "build"
7. Heuristic stack probe (*.sln → dotnet build; go.mod → go test ./...)
8. None found → mode=warn, emit pipeline.skipped, allow push
```

**CI parity check (Phase 3+):** lint that `.github/workflows/ci-pr.yml` delegates to the runner (`bunx @jsr/orchestra__pipeline` or `./orca pipeline run`) — not inline duplicate step commands.

---

## Platform config (Orchestra DB)

Extend `Project` (or a related table) for per-project overrides without forking repo contracts:

| Field | Purpose |
|-------|---------|
| `ValidationRequired` | If true, no contract → fail job instead of warn |
| `PrePushMode` | Override `triggers.pre-push.mode` (`strict` / `warn` / `skip`) |
| `DefaultWorkflow` | Override workflow name (default `validate`) |
| `CapabilitiesAllowlist` | Cap SDK installs (e.g. deny `dotnet` for JS-only projects) |
| `PostPushCiWatch` | Enable L3 for task-linked jobs |
| `PipelineExecutor` | `github-actions` \| `orchestra` (future) — where L2 runs |

Job-level env overrides (existing pattern via sandbox provisioning):

| Env | Purpose |
|-----|---------|
| `ORCHESTRA_SKIP_VALIDATION=1` | Emergency / orchestration-only — skip L1 |
| `ORCHESTRA_VALIDATION=build-only` | Force compile-only profile alias |
| `ORCHESTRA_SKIP_DOCKER=1` | Set by sandbox; CI sets `0` |

Orchestration-only jobs (existing `isOrchestrationOnlyPrompt`) auto-set `skip` when diff is ephemeral scratch only.

---

## Project-type matrix

How the strategy handles common repo shapes:

| Repo type | Typical contract | L1 (sandbox) | L2 (CI) | Notes |
|-----------|------------------|--------------|---------|-------|
| .NET monorepo (Orchestra) | `validate.sh` / yaml profile | build + unit (no Docker) | + Testcontainers | Dogfood first |
| Node / React SPA | `bun run build` + `test` | ✅ | e2e in CI | Bun in image |
| Python | `pytest` / `ruff` | lazy `pip`/`uv` in venv under scratch | mypy, integration | venv per job |
| Go | `go test ./...` | lazy `go` install | race detector job | single binary |
| Rust | `cargo test` | lazy rustup (heavy — warn) | full CI | consider build-only L1 |
| Terraform / IaC | `terraform validate` | ✅ if tf installed | plan in CI | no push of secrets |
| Docs / markdown only | `docs-only` profile or trigger skip | skip | link check optional | path triggers |
| Library with no tests | `build` only | compile | CI adds tests later | honest minimum bar |
| Monorepo (Nx/Turbo) | profile per package or root `validate` | workspace build | affected tests in CI | path-profiles |
| No CI yet | contract required | L1 only | none | Project.ValidationRequired |
| Orchestration task fan-out | skip | skip | n/a | orca task create only |

**Key:** One platform code path; repos differ only in contract content and capabilities list.

---

## Capability provisioning (avoid bloated worker image)

**Do not** bake every SDK into the worker image. Default image stays lean (Bun, git, bash — today).

**Provisioning is a separate step from validation.** Worker bootstrap calls `provisionPipeline()` (exposed as `orca pipeline provision`) after clone. The validate runner never installs toolchains — it only executes workflow steps and reads already-provisioned tools from `PATH`.

At bootstrap, after clone:

1. Parse resolved validation config → union of `capabilities` for the sandbox context
2. `orca pipeline provision` — for each missing capability, run idempotent install into `/sandbox/.orchestra/tools/`
3. Prepend `PATH` and set env (`DOTNET_ROOT`, etc.) on the worker process
4. Agent harness starts immediately — **no validate gate on a clean checkout** (jobs on `main` should not burn minutes proving the baseline; pre-push validation still blocks push after edits)

| Capability | Install strategy | Approx cold cost |
|--------------|------------------|------------------|
| `bun` | In image | 0 |
| `dotnet:10` | `dotnet-install.sh --channel 10.0` | 30–60s + download |
| `node:20` | fnm/nvm or apt | 20–40s |
| `python:3.12` | apt / uv | 20–40s |
| `go:1.22` | official tarball | 15–30s |
| `terraform` | Hashicorp apt | 10–20s |

**Optional future:** Project-linked sandbox disk images preloaded with common capabilities — optimization, not architecture.

---

## Scaling to Orchestra Pipelines (future CI platform)

The contract is designed so a first-party pipelines product is a **new executor**, not a schema rewrite.

### What stays the same

| Concept | Agent sandbox (today) | GHA adapter (today) | Orchestra Pipelines (future) |
|---------|----------------------|---------------------|------------------------------|
| Contract file | `.orchestra/pipeline.yaml` | same | same |
| Step definitions | `workflows.*.steps` | same | same |
| Capability model | `capabilities` + `orca pipeline provision` | runner image + setup | managed runner pools |
| Entry point | `orca pipeline run` / `provision` | same | same (native scheduler invokes runner) |
| Events | `pipeline.*` | same (via SB or webhook) | same — first-class in Orchestra UI |

### What changes per executor

| Concern | Sandbox | GHA adapter | Orchestra Pipelines |
|---------|---------|-------------|---------------------|
| Trigger source | `pre-push` in worker | `pull_request` webhook | native trigger registry |
| Context | `sandbox` | `ci` (+ setup actions) | `ci`, `deploy`, custom pools |
| Docker | not provided | provided | provided on selected pools |
| Secrets | env injected at provision | GHA secrets → env | Orchestra KV → env |
| Parallelism | sequential v1 | matrix via adapter gen | native matrix / DAG |
| Caching | `/sandbox/.orchestra/` | GHA cache action | platform cache service |

### Executor interface (internal API to implement once)

```
interface PipelineExecutor {
  readonly context: string;
  readonly provides: Capability[];

  provision(capabilities: Capability[]): Promise<void>;  // orca pipeline provision / worker bootstrap
  run(workflow: Workflow, trigger: Trigger): Promise<RunResult>;  // validate/run — no install
  stream: AsyncIterable<PipelineEvent>;
}
```

Implementations:

- `SandboxExecutor` — worker pre-push (Phase 2)
- `LocalExecutor` — `orca pipeline run` on dev machine
- `GitHubActionsAdapter` — thin workflow that delegates to runner (Phase 1)
- `OrchestraPipelinesExecutor` — scheduled jobs on ACA/AKS runners (future)

Adding Orchestra Pipelines means shipping a new executor + trigger wiring, **not** asking teams to redefine builds.

### v1 choices that unlock v2

Build these into Phase 0–1 even before Orchestra Pipelines exists:

1. **Step ids + `needs` DAG** — free parallelism and deploy stages later
2. **Contexts as capability sets** — not duplicate workflows per runtime
3. **`@orchestra/pipeline` shared library** — workspace + JSR; sandbox and CI call identical code
4. **`pipeline.*` events** — not `validation.*` — so job UI works for any workflow
5. **Triggers as data** — `pre-push`, `pull_request`, `push`, `schedule` in yaml; executors subscribe to subsets
6. **No inline CI commands** — GHA must delegate via `bunx @jsr/orchestra__pipeline` or `./orca pipeline run` (lint/enforce)

### Migration path

```
Today     Phase 1: pipeline.yaml + scripts/validate.sh
          GHA: bunx @jsr/orchestra__pipeline (after JSR publish); dogfood uses ./orca until then

Near      Phase 3: orca pipeline lint — verifies GHA delegates to runner
          publish-jsr.yml (OIDC, no token) tags @orchestra/pipeline
          Optional later: npm mirror @nquandt/*; orchestra/pipeline-run GitHub Action

Future    Project.PipelineExecutor = orchestra
          Orchestra Pipelines runs pull_request + deploy from same yaml
          GHA adapter optional for customers who keep GitHub CI
```

### Out of scope for contract (adapter / platform concerns)

Keep these **out** of `.orchestra/pipeline.yaml` so the spec stays portable:

- `runs-on`, `container:`, GitHub `uses:` actions
- Azure DevOps task types
- Orchestra-internal job ids, sandbox URLs
- Secret values (names only, resolved by executor)

---

## Options considered (platform-level)

### A. Prompt-only

- **Verdict:** L0 supplement only

### B. Post-push CI poll (block job success until checks green)

- **Verdict:** L3 async watch — good for task reopen, bad as primary gate (doesn't prevent push, minutes of latency)

### C. API-side validation container

- **Verdict:** Rejected — duplicates repo state, complex concurrency, still no Docker in ACA API container

### D. Pre-push gate in worker + repo contract (recommended)

- Worker runs resolved contract before push; lazy SDK install
- **Verdict:** **Primary L1 mechanism**

### E. Compile-only minimum bar

- **Verdict:** Valid `profile` or `--build-only` flag inside D; repos choose depth

### F. Remote validation service (hosted build farm)

- Orchestra API triggers ephemeral GHA `workflow_dispatch` or Azure DevOps run
- **Verdict:** Future exploration if lazy install proves too slow; not v1

---

## Orchestra dogfood example (this repo)

From [`.github/workflows/ci-pr.yml`](../../.github/workflows/ci-pr.yml):

```bash
bun install
dotnet restore src/Orchestra.AppHost/Orchestra.AppHost.csproj
dotnet build   src/Orchestra.AppHost/Orchestra.AppHost.csproj -c Debug --no-restore
dotnet test    tests/Orchestra.Shared.Tests/Orchestra.Shared.Tests.csproj -c Debug --no-build
```

| Step | Needs Docker? | Notes |
|------|---------------|-------|
| `bun install` | No | Root workspace + Agent/Cli deps |
| `dotnet build AppHost` | No | Compiles Api, Processor, Shared, Web |
| `dotnet test Shared.Tests` | **Yes** (Testcontainers) | Skipped when `ORCHESTRA_SKIP_DOCKER=1` |

---

## Implementation phases

### Phase 0 — Contract spec + shared runner (platform)

- Finalize `pipeline.yaml` schema (above)
- Add `src/Orchestra.Pipeline/` workspace package (`@orchestra/pipeline` + `jsr.json`)
- `orca pipeline run` in CLI wraps the workspace package
- `orca pipeline dry-run` CLI commands
- Worker: discovery stub — log resolved workflow + context
- Document executor interface in `spec/worker-sdk.md`

### Phase 1 — Orchestra dogfood: one contract, two executors

1. Add `.orchestra/pipeline.yaml` with `validate` workflow
2. Add [`scripts/validate.sh`](../../scripts/validate.sh) — `./orca pipeline run` locally, `bunx @jsr/orchestra__pipeline` fallback for GHA
3. Point `ci-pr.yml` at `./scripts/validate.sh` until JSR publish; then pin `bunx @jsr/orchestra__pipeline@…`
4. Test split: Docker traits when `ORCHESTRA_SKIP_DOCKER=1`
5. AGENTS.md: agents run `./scripts/validate.sh` before finishing code turns
6. (When ready) `.github/workflows/publish-jsr.yml` for `@orchestra/pipeline` (OIDC)

### Phase 2 — Worker L1 hard gate (SandboxExecutor)

1. Worker uses `@orchestra/pipeline` with `SandboxExecutor`
2. Pre-push trigger: `triggers.pre-push` from yaml; path variants; `mode: strict` blocks push
3. Lazy capability provisioning before run
4. Stream `pipeline.*` events
5. Hook in `gracefulShutdown` **before** `pushBranchIfChanged`

### Phase 3 — Project settings + CI lint

- API/DB fields for `ValidationRequired`, `PrePushMode`, `PipelineExecutor`
- `orca pipeline lint` — contract schema + "GHA delegates to runner" check
- UI: project settings; warn when repo has no contract

### Phase 4 — L3 post-push CI watch (optional)

- Poll check run on configured executor (GHA today; Orchestra Pipelines when available)
- On failure: task note / reopen

### Phase 5 — Orchestra Pipelines (future product)

- Managed runners with `ci` / `deploy` contexts
- Native trigger registry wired to same `pipeline.yaml`
- GHA adapter remains for customers who want GitHub-hosted CI

---

## Test split for `--no-docker`

```csharp
// Skip when ORCHESTRA_SKIP_DOCKER=1
public sealed class RequiresDockerFact : FactAttribute { ... }
```

All Testcontainers tests must use the attribute/collection so sandbox runs are honest about what they skip.

---

## Hook point (code)

```
worker bootstrap (index.ts)
  └─ bootstrapToolchain()          ← orca pipeline provision (deterministic)

worker.ts gracefulShutdown() / ValidatingFollowUpSource
  ├─ pipelineRunner.load(".orchestra/pipeline.yaml")
  ├─ pipelineRunner.resolve("validate", trigger=pre-push)
  ├─ pipelineRunner.run()          ← validate only; no provision
  ├─ pushBranchIfChanged()           ← existing
  ├─ buildHandoffObject()
  ├─ watchRemoteCi()                 ← L3 optional (Phase 4)
  └─ emit worker.completed
```

---

## Events

Unified `pipeline.*` namespace — same events whether steps ran in sandbox, GHA, or Orchestra Pipelines:

| Event | Payload highlights |
|-------|-------------------|
| `pipeline.run.start` | `workflow`, `context`, `trigger`, `executor` |
| `pipeline.step.start` | `stepId`, `run` |
| `pipeline.step.output` | streamed stdout/stderr |
| `pipeline.step.end` | `stepId`, `success`, `durationMs`, `exitCode`, `skippedReason?` |
| `pipeline.run.end` | `success`, `durationMs`, `failedStep?` |
| `pipeline.skipped` | `reason` (no contract, path trigger, orchestration-only) |
| `pipeline.ci-failed` | L3 — `checkUrl`, `executor`, `taskId` |

Legacy alias `validation.*` → `pipeline.*` during transition (Processor accepts both).

---

## Decision summary

| Approach | Deterministic | Multi-repo | Catches PR #16 | Needs sandbox Docker |
|----------|---------------|------------|----------------|----------------------|
| Prompt only | ❌ | ✅ | ❌ | No |
| Post-push CI poll | ⚠️ async | ✅ | ✅ | No |
| Worker + repo contract | ✅ | ✅ | ✅ (build); partial tests | No |
| Baked SDK mega-image | ✅ | ⚠️ fragile | ✅ | No |
| Full CI parity in sandbox | ✅ | ✅ | ✅ | **Yes** (unavailable) |

**Recommendation:** **Repo-owned contract + lazy capabilities + L1 pre-push gate + existing remote CI (L2) + optional L3 watch.**

---

## Resolved decisions (formerly open questions)

| # | Question | Decision |
|---|----------|----------|
| 1 | Per-repo config | **`.orchestra/pipeline.yaml`** + Project DB overrides |
| 2 | Frontend-only changes | **Path-triggered workflow variants** (`validate-frontend`) |
| 3 | Fail vs warn | **`strict` default** when contract exists; `warn` on discovery fallback |
| 4 | Monorepos | **Multiple workflows + path variants**; shared capabilities block |
| 5 | Repos without CI | **L1 only** until they add CI or Orchestra Pipelines |
| 6 | SDK in worker image | **Lazy install** via capabilities; optional pre-baked disks later |
| 7 | Same def for agents + CI | **Yes — non-negotiable.** One yaml; runner via `@orchestra/pipeline` (workspace + JSR) |
| 8 | Future Orchestra Pipelines | **New executor + triggers**, same contract; no second schema |
| 9 | GHA distribution | **`bunx @jsr/orchestra__pipeline@<ver>`** — no custom Action v1; commit `.npmrc` for `@jsr` registry |
| 10 | Registry / scope | **JSR `@orchestra/*`** (scope available); npm `@nquandt/*` optional mirror only |

---

## Immediate fix (PR #16)

Compile fixes on branch `orchestra/bcb9f7cc8d72`:

- `Orchestra.Processor/Program.cs` — restore `if (!appended)` terminal redelivery block; `cancelJob` rename
- `Orchestra.Api/Program.cs` — `{ type = "cancel" }` (C# anonymous type, not JS)

---

## ADR candidate

Promote to **ADR-12: Repo pipeline contract (`pipeline.yaml`)** after Phase 1 lands:

- Teams define workflows once in `.orchestra/pipeline.yaml`
- Agents (pre-push), CI (`bunx @jsr/orchestra__pipeline`), and future Orchestra Pipelines execute via `@orchestra/pipeline`
- **Contexts** express runtime capability differences; **steps** are identical across executors
- Capabilities installed lazily in sandbox; preinstalled on CI runners
- Contract excludes executor-specific syntax (no `runs-on`, no ADO task types)
