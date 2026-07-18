# Pipeline contract — setup guide for repo owners

> How to define `.orchestra/pipeline.yaml` so agents, sandboxes, and CI share one quality bar — with lessons from Orchestra dogfood.

**Related:** [s07-agent-pre-push-validation.md](spikes/s07-agent-pre-push-validation.md) (design spike), [`@orchestra/pipeline`](../src/Orchestra.Pipeline/README.md) (runner), [behaviors/README.md](behaviors/README.md) (test tiers).

---

## Why a pipeline contract?

Orchestra agents edit your repo and push on completion. Prompt-only guidance ("run tests before finishing") is unreliable. A **committed pipeline contract** gives every executor the same definition of "green":

| Executor | When it runs | Context |
|----------|--------------|---------|
| Agent TUI `/validate`, `/commit` | During session | `sandbox` |
| Worker pre-push gate | After agent work; **push may already have run** at `agent_end` (durability) | `sandbox` |
| GitHub Actions / ADO | On pull request | `ci` |
| Local dev | `orca pipeline validate` | `sandbox` or `ci` |

One file, many runtimes. Do not fork step lists per environment.

---

## Minimum viable setup

1. **Add** `.orchestra/pipeline.yaml` at the repo root (committed).
2. **Add** `scripts/validate.sh` — thin wrapper that calls the pipeline runner:

   ```bash
   #!/usr/bin/env bash
   set -euo pipefail
   ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
   cd "$ROOT"
   exec ./orca pipeline run validate --context "${ORCHESTRA_PIPELINE_CONTEXT:-auto}" "$@"
   ```

   In CI without `orca`, fall back to `bunx --bun @jsr/orchestra__pipeline` (see Orchestra's [`scripts/validate.sh`](../scripts/validate.sh)).

3. **Point CI** at one step:

   ```yaml
   - run: ./scripts/validate.sh
   ```

4. **Document for agents** in `AGENTS.md`: run `./scripts/validate.sh` (or `orca pipeline validate`) before finishing code turns.

That is enough for the worker pre-push gate, TUI `/validate`, and `/commit` preflight to pick up the contract automatically.

---

## Schema essentials

```yaml
version: 1

capabilities:
  bun: {}
  dotnet: { version: "10" }
  docker: {}

contexts:
  sandbox:
    provides: [bun, dotnet]
    env:
      ORCHESTRA_SKIP_DOCKER: "1"   # example: no docker in sandbox yet
  ci:
    provides: [bun, dotnet, docker]
    env:
      ORCHESTRA_SKIP_DOCKER: "0"

workflows:
  validate:
    description: Build + test
    context: auto

    triggers:
      pre-push:
        mode: strict
        paths:
          include: ["**/*"]
          exclude: ["docs/**", "*.md", "spec/**"]
      pull_request: {}

    steps:
      - id: build
        run: <your build command>
        needs: [dotnet]
      - id: test
        run: <your test command>
        needs: [dotnet]
```

### Rules we follow

| Rule | Rationale |
|------|-----------|
| **Contexts, not forks** | Same `steps` everywhere; differ only `context.provides` and `context.env`. |
| **Steps declare `needs:`** | Runner skips steps when the active context lacks a capability (with a log line), instead of failing obscurely. |
| **Shell `run:` commands** | Executor-agnostic. No `runs-on:`, no `uses: actions/checkout` in the contract. |
| **Stable step `id`s** | Used in failure reports, DAG ordering, and agent resolve prompts. |
| **Thin scripts for complex gates** | Put multi-line or branching logic in `scripts/*.sh`; keep yaml readable. |

---

## Sandbox vs CI: one workflow, different env

`context: auto` resolves to:

- **`sandbox`** — local TUI, worker pre-push, `orca pipeline validate` (default)
- **`ci`** — `CI=true`, `GITHUB_ACTIONS=true`, or explicit `--context ci`

Use **`context.env`** to toggle behavior instead of duplicating workflows.

### Example: Docker-heavy tests

```yaml
contexts:
  sandbox:
    provides: [bun, dotnet]
    env:
      ORCHESTRA_SKIP_DOCKER: "1"
  ci:
    provides: [bun, dotnet, docker]
    env:
      ORCHESTRA_SKIP_DOCKER: "0"
```

In .NET tests, gate Testcontainers fixtures on `ORCHESTRA_SKIP_DOCKER` (Orchestra uses `[RequiresDockerFact]`). Steps with `needs: [docker]` are skipped in sandbox when docker is not in `provides`.

**Lesson (Orchestra):** We initially ran *fewer* tests in sandboxes than CI because docker was CI-only. That trained agents to pass locally and fail on PR. Once Docker shipped in the worker image ([sandbox-docker.md](sandbox-docker.md)), we aligned `sandbox` and `ci` capabilities so the pre-push gate matches CI.

---

## Generated artifacts: sandbox sync vs CI committed check

**Problem we hit:** Agents change API endpoints, regenerate OpenAPI / TypeScript types in the working tree, then `/commit` runs validation **before** staging. A naive drift gate (`git diff --exit-code` on generated paths) compares against **HEAD**, not against the API source — so correct, uncommitted contract updates fail validation. The agent cannot commit its way out.

**Pattern:** Split the check by context.

| Mode | When | What it verifies |
|------|------|------------------|
| **Sync** (sandbox default) | `/validate`, `/commit`, worker retry | Regeneration is idempotent; working tree matches API build output. Uncommitted generated files are OK. |
| **Committed** (CI) | Pull request, merge gate | After regeneration, `git diff` is clean — nobody merged API changes without committed artifacts. |

Orchestra implementation:

```yaml
# ci context only
env:
  ORCHESTRA_CONTRACT_CHECK_COMMITTED: "1"
```

```yaml
- id: openapi-contract
  run: ./scripts/check-api-contract.sh
  needs: [dotnet, bun]
```

`check-api-contract.sh` regenerates, then either runs `git diff --exit-code` (CI) or verifies a second regeneration is a no-op (sandbox). See [ADR-14](decisions.md) for the API contract story.

**Takeaway for repo owners:** Any **generated file checked into git** (OpenAPI, protobuf, GraphQL types, lockfile snapshots) needs the same split:

- **Sandbox / pre-commit path** — "is the working tree internally consistent after regen?"
- **CI path** — "did the PR include the regenerated files?"

Do not use `git diff --exit-code` alone in workflows that run before commit.

---

## Step ordering

Order steps so downstream consumers see fresh artifacts:

```
install deps → restore → build → codegen / contract sync → unit tests → integration / docker smoke
```

Orchestra `validate` workflow:

1. `install-js` — `bun install`
2. `restore` / `build` — `dotnet` (emits OpenAPI at build time)
3. `openapi-contract` — regen + drift gate (before TS tests that import `@orchestra/api-contract`)
4. `test-ts` — Bun behavior + unit tests
5. `test` — .NET tests (Testcontainers when docker available)
6. `docker-api` — Dockerfile smoke (catches COPY layout bugs a plain `dotnet build` misses)

Put **codegen before tests that depend on generated output**. Put **expensive docker steps last** so fast failures surface early.

---

## Pre-push path filters

Agents editing only docs should not pay for a full compile. Use `triggers.pre-push.paths`:

```yaml
triggers:
  pre-push:
    mode: strict
    paths:
      include: ["**/*"]
      exclude: ["docs/**", "*.md", "spec/**", "AGENTS.md"]
```

- **`mode: strict`** — failure blocks push (worker + agent retry loop).
- **`mode: warn`** — log failure, push anyway (discovery fallback uses this).
- **`mode: skip`** — never run on pre-push.

CI `pull_request` triggers ignore `mode`; they always run when the workflow is invoked.

---

## How agents interact with the contract

| Surface | Behavior |
|---------|----------|
| `/validate` | Runs `validate` workflow in `sandbox` context; on failure, injects a resolve prompt into the active session. |
| `/commit` | Runs pipeline `validate` preflight when `.orchestra/pipeline.yaml` exists, then stages and commits. Repo-specific codegen/drift checks belong in pipeline steps (e.g. Orchestra's `openapi-contract`). |
| `/commit no-validate` | Operator escape hatch — no pipeline preflight; stage + commit message + `git commit` only. |
| Worker end-of-session | Runs pre-push `validate` while the session is still alive; on failure, retries up to `ORCHESTRA_VALIDATION_MAX_ATTEMPTS` (default 3) with failure output as a follow-up turn. |

**Implications for repo owners:**

1. **Keep the `validate` workflow fast enough for interactive retry** — agents will loop on failures. Multi-minute docker pulls are OK at the end; put them after compile/test.
2. **Step output is shown in the TUI transcript** — use clear `echo` banners in shell scripts so agents can see which sub-step failed.
3. **Failure messages should be actionable** — prefer `scripts/foo.sh` with explicit error text over opaque one-liners.

---

## Test tiers (what belongs in the contract)

Not everything needs to run in the sandbox pre-push gate.

| Tier | Cost | Put in `validate`? | Example |
|------|------|-------------------|---------|
| **L0 — unit** | Free | Yes | Alias parsing, pure helpers |
| **L1 — scenario** | Free | Yes | Mocked TUI commands, scripted agent loops |
| **L2 — integration** | Docker | Yes if sandbox has docker; else CI-only skip | Testcontainers SQL |
| **L3 — live external** | Credits / flaky | No — nightly or manual | Live LLM smoke |

Orchestra runs L0+L1 via `./scripts/test-ts.sh` and L2 via `dotnet test` with docker gating. See [behaviors/README.md](behaviors/README.md).

**Do not** put deploy, release, or e2e against production in `validate`. Add separate workflows (`deploy`, `e2e`) later; `validate` is the compile+test bar.

---

## CI wiring

### GitHub Actions (minimal)

```yaml
jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-dotnet@v4
        with:
          dotnet-version: "10.0.x"
      - uses: oven-sh/setup-bun@v2
      - run: ./scripts/validate.sh
```

`validate.sh` with `ORCHESTRA_PIPELINE_CONTEXT=auto` picks `ci` when `GITHUB_ACTIONS=true`, so `ci` context env (e.g. `ORCHESTRA_CONTRACT_CHECK_COMMITTED`) applies automatically.

### Dry-run locally

```bash
orca pipeline dry-run validate --context sandbox
orca pipeline dry-run validate --context ci
```

Use dry-run to confirm which steps run or skip before pushing a contract change.

---

## Capability provisioning

**Provisioning and validation are separate commands.** `orca pipeline validate` (and `run`) only execute workflow steps — they never download or install toolchains. Missing capabilities cause steps to be **skipped** (with a log line), not auto-installed.

| Command | What it does |
|---------|----------------|
| `orca pipeline provision` | Installs missing capabilities (dotnet, node, python) into `ORCHESTRA_SCRATCH_DIR/tools` (default `/sandbox/.orchestra/tools`) and prepends `PATH` |
| `orca pipeline validate` | Runs the `validate` workflow steps only |

### Who runs provision?

| Environment | Provision | Validate |
|-------------|-----------|----------|
| **Cloud worker sandbox** | Worker bootstrap (`bootstrapToolchain`) before the agent's first turn | Startup validation + pre-push gate |
| **Local dev (tools on PATH)** | Not needed | `./scripts/validate.sh` or `orca pipeline validate` |
| **Local sandbox simulation** | `orca pipeline provision --context sandbox` once | `orca pipeline validate --context sandbox` |
| **CI (GitHub Actions)** | Workflow setup steps (`setup-dotnet`, `setup-bun`, …) | `./scripts/validate.sh` with `--context ci` |

In sandbox context, validate **does** pick up tools already installed under the scratch tools directory (via `PATH`) — it just never installs them itself.

Declare only capabilities you actually use in `needs:`. Phantom capabilities slow bootstrap provisioning.

```bash
# Local sandbox-style run (after provision, or when dotnet/bun already on PATH)
orca pipeline provision --context sandbox   # optional — installs dotnet/node/python if missing
orca pipeline validate --context sandbox
orca pipeline dry-run validate --context sandbox
```

---

## Common pitfalls

| Pitfall | Symptom | Fix |
|---------|---------|-----|
| `git diff` on generated files in sandbox | `/commit` fails after correct API change | Split sync vs committed check (see above). |
| Different steps in sandbox vs CI | Agent passes, PR fails (or vice versa) | One workflow; use `context.env` and `needs: [docker]`. |
| Codegen after tests | TS/C# compile errors referencing stale types | Reorder steps. |
| No path excludes | Doc-only agent runs full compile | Add `pre-push.paths.exclude`. |
| Monolithic yaml commands | Opaque failures, hard to reuse | Extract `scripts/*.sh`. |
| Incremental build masking errors | `docker build` fails though `dotnet build` passed | Add a Dockerfile smoke step. |
| Prompt-only validation | Compile errors land on GitHub | Commit `.orchestra/pipeline.yaml`; worker enforces it. |

---

## Orchestra reference contract

The dogfood contract lives at [`.orchestra/pipeline.yaml`](../.orchestra/pipeline.yaml). Supporting scripts:

| Script | Role |
|--------|------|
| [`scripts/validate.sh`](../scripts/validate.sh) | Entry point for agents, worker, GHA |
| [`scripts/generate-api-types.sh`](../scripts/generate-api-types.sh) | OpenAPI → `@orchestra/api-contract` |
| [`scripts/check-api-contract.sh`](../scripts/check-api-contract.sh) | Sandbox sync + CI committed drift gate |
| [`scripts/test-ts.sh`](../scripts/test-ts.sh) | Bun L0+L1 tests |

Validate end-to-end locally:

```bash
./scripts/validate.sh                    # sandbox (auto)
ORCHESTRA_PIPELINE_CONTEXT=ci ./scripts/validate.sh   # CI semantics
```

---

## Checklist for new repos

- [ ] `.orchestra/pipeline.yaml` with `version: 1` and a `validate` workflow
- [ ] `scripts/validate.sh` delegating to `orca pipeline run` or JSR runner
- [ ] CI job calling `./scripts/validate.sh`
- [ ] `AGENTS.md` (or equivalent) telling agents to validate before finishing
- [ ] `contexts.sandbox` and `contexts.ci` with intentional differences only in `provides` / `env`
- [ ] Generated artifacts use sync-vs-committed pattern if validation runs before commit
- [ ] Pre-push path excludes for docs-only changes
- [ ] Step ids stable; failure output readable in TUI transcript

---

## Further reading

- [s07-agent-pre-push-validation.md](spikes/s07-agent-pre-push-validation.md) — tiered enforcement (L0–L3), discovery chain, event schema
- [sandbox-validation-architecture.md](sandbox-validation-architecture.md) — push-before-validate, ACR shim, observability, rollout
- [task-job-lifecycle.md](task-job-lifecycle.md) — in-session validation retry and `ORCHESTRA_VALIDATION_MAX_ATTEMPTS`
- [sandbox-docker.md](sandbox-docker.md) — running docker in sandboxes for parity with CI
- [decisions.md](decisions.md) ADR-14 — generated TypeScript API contract
