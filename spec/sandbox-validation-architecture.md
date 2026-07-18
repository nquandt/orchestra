# Sandbox validation & Docker architecture

> **Status:** Agreed direction (2026-07-17). Partially implemented; see [Implementation status](#implementation-status).  
> **Related:** [pipeline-contract.md](pipeline-contract.md), [sandbox-docker.md](sandbox-docker.md), [task-job-lifecycle.md](task-job-lifecycle.md), [agent-harness.md](agent-harness.md), [spikes/s07-agent-pre-push-validation.md](spikes/s07-agent-pre-push-validation.md), [spikes/s08-docker-in-sandbox.md](spikes/s08-docker-in-sandbox.md).

This document captures platform decisions from dogfood incidents (stuck jobs, `docker-api` latency, ACR scale) and the planned architecture going forward.

---

## Design principles

1. **Provision ≠ validate** — Toolchain install (`orca pipeline provision`) runs at worker bootstrap. The agent starts **without** a full `validate` workflow gate on a clean checkout.
2. **Push before validate (durability)** — Git push runs at **`agent_end`** (and other turn boundaries) **before** shutdown pre-push validation. Work must not be lost when validation fails or the sandbox exits. Validation still gates **job success**, auto-PR, and task completion — not initial persistence of commits.
3. **Platform owns Docker policy** — Consumer repos keep plain `docker build` / Testcontainers in `.orchestra/pipeline.yaml`. Orchestra chooses remote vs local via a sandbox **docker shim** and pipeline runner build intent.
4. **Validate ≠ publish (images)** — ACR smoke builds use **`--no-push`**. Only **produce** flows push ephemeral, job-scoped tags when a later step needs a runnable image.
5. **Observable long steps** — A job sitting on `docker-api` for ten minutes must show phase + progress, not look hung.
6. **Sandbox tier matches workload** — Docker-heavy validate needs **2 CPU / 4 GB** (L tier / 40 GB disk where available), not default M (1 CPU / 2 GB / 20 GB).

---

## Validation lifecycle (when what runs)

| Phase | When | What | Blocks |
|-------|------|------|--------|
| **Bootstrap provision** | Before agent first turn | `orca pipeline provision` only | Job start if provision hard-fails |
| **Agent session** | During job | Agent edits; local TUI `/validate` is operator-driven | Nothing platform-enforced |
| **Push (durability)** | `agent_end` / turn boundaries | `git push` work branch when there are commits | Nothing — **intentional early push** |
| **Pre-push validate** | Agent idle / shutdown | `validate` workflow, `trigger=pre-push`, path filters | Job terminal success, auto-PR eligibility, in-session retry loop |
| **CI** | On PR / merge | `context: ci` via `./scripts/validate.sh` | Merge gate (GitHub Actions) |

### Push-before-validate (intentional)

**Order in the worker today:**

```
clone → provision → harness (agent) → push on agent_end → … → pre-push validate on shutdown → handoff / auto-PR
```

**Why push first:**

- If pre-push validation fails (strict mode) or the sandbox is **Stopped** (idle suspend, OOM, platform kill), commits already exist on the remote work branch.
- Humans can cherry-pick, open a manual PR, or re-run the task without losing agent work.
- CI on the branch still catches regressions before merge to `main`.

**What validation still gates:**

- Job **`Completed`** vs **`Failed`** (after retry budget).
- **Auto-PR** (typically after validate pass at shutdown — branch may already be pushed).
- **In-session retry** — `ValidatingFollowUpSource` injects fix turns before terminal failure.

**What validation does not gate:**

- First push of agent commits to `orchestra/{jobId}` (or work branch).

Do **not** reorder to validate-then-push without an explicit product decision and migration plan.

---

## Startup validation (removed)

**Previous behavior:** Worker ran full `validate` on a clean checkout before the agent's first turn. Jobs often died on Orchestra dogfood `docker-api` during startup; sandboxes idle-stopped while SQL still showed **Running**.

**Current behavior:** Startup validate gate removed from `worker.ts`. Bootstrap = clone + **`bootstrapToolchain()`** (`provision` only) → harness.

See [agent-harness.md](agent-harness.md) worker bootstrap section.

---

## Pre-push validation

Runs from `runPrePushValidation()` at:

- Harness idle / shutdown (`gracefulShutdown`)
- In-session retry when agent completes (`ValidatingFollowUpSource`)

Uses `.orchestra/pipeline.yaml` workflow `validate`, trigger `pre-push`, sandbox context.

**Observed dogfood timing (job `ca5e911ec5aa`):** Agent ~1 min; shutdown validate ~11 min (mostly local `docker-api` `docker build`). Job **Completed** with PR; UI looked hung on `▶ validate: docker-api` due to missing step output in the feed.

---

## Pipeline step output & observability

| Signal | Persisted to SQL/SB? | Notes |
|--------|----------------------|-------|
| `pipeline.step.start` / `pipeline.step.end` | Yes | Metadata only |
| `pipeline.step.output` | **No** (filtered) | Prevented 1000+ event flood breaking job feed rehydration |
| Step stdout locally | In-worker memory | Last ~120 lines on **failure** injected into fix prompt |
| ACR build logs | Planned | Shim streams to stderr + throttled tail event on fail |
| Worker `/tmp/worker.log` | Ephemeral | Lost when sandbox deleted |
| `orca logs` / `/api/logs/*` | API + Processor containers only | Not worker sandboxes |

**Planned UX:**

- Feed phase label: **“Pre-push validation…”** after agent completes.
- Throttled failure tail on `pipeline.step.end` when `success=false`.
- Activity during validate to reduce idle auto-suspend mid-step (heartbeat / extend suspend window).

---

## Job lifecycle & reconciliation

| Mechanism | Purpose |
|-----------|---------|
| `ReconcileSandboxStopped` | Active job + sandbox **Stopped** → job **Failed**, `worker.error`, task sync |
| `aca sandbox get` | Fixed from incorrect `sandbox show` (reconcile was no-op) |
| Reconcile on `GET /api/jobs` | Dashboard poll heals stale **Running** rows |
| Sync cancel on `DELETE /api/jobs/{id}` | Immediate SQL + event, not SB-only |

**Optional backlog:** Processor background reconcile every ~60s; upload worker log tail on `worker.error` while sandbox briefly exists.

---

## Docker in sandboxes (local dockerd)

See [sandbox-docker.md](sandbox-docker.md) for worker image, `dockerd` entrypoint, Testcontainers, tiers.

**Summary:**

- **Testcontainers / `docker run` / compose** — local `dockerd` (unchanged).
- **M tier default today:** 1000m CPU, 2048Mi RAM, 20480Mi disk — tight for full dogfood validate + local `docker build`.
- **Target default for worker jobs:** 2000m CPU, 4096Mi RAM (L tier disk where ACA maps it).

**Shared `/var/lib/docker` volume across sandboxes:** **Not planned** — concurrent `dockerd` on one graph is unsafe. Optional read-only blob cache of `docker save` tarballs is a separate optimization.

---

## Remote builds via ACR (platform docker shim)

Consumers **do not** add `az acr build` to their pipeline YAML. Orchestra intercepts **`docker build`** in sandboxes.

### Architecture

```
.orchestra/pipeline.yaml  (unchanged consumer verbs)
        │
@orchestra/pipeline (context=sandbox | ci)
  • infer build intent (verify vs produce)
  • export ORCHESTRA_DOCKER_IMAGE_* between steps
        │
Worker: /usr/local/bin/docker shim → docker.real
  • docker build → ACR (verify or produce)
  • docker run/pull/compose → local dockerd
```

**Env (injected by `AcaSandboxService`):**

- `ORCHESTRA_ACR_NAME`, `ORCHESTRA_ACR_LOGIN_SERVER`
- `ORCHESTRA_DOCKER_BUILD_BACKEND=acr` (cloud default)
- Worker MI: scoped **AcrPush** / build on validation registry only

### Three build intents

| Intent | When | ACR behavior | Registry retention |
|--------|------|--------------|-------------------|
| **`verify`** | Standalone `docker build`; no later step uses that tag | `az acr build --no-push` | Nothing tagged; lifecycle on untagged/cache |
| **`produce`** | Later workflow step references the built tag (inferred or explicit `outputs.dockerImage`) | Build + push `orchestra-builds/{jobId}/{stepId}:{sha}`; **pull + retag locally** | Delete prefix on job terminal + lifecycle policy |
| **`release`** | CI / deploy only | Real tags to deploy registry | Product release process |

**Inference (no yaml change):** Pipeline runner scans steps after a `docker build` for the `-t` name in later `run` scripts. Match → **produce**; else → **verify**.

**Explicit (optional contract extension):**

```yaml
- id: build-api
  run: docker build -t myapp:test .
  outputs:
    dockerImage: myapp:test
```

### Testcontainers & integration tests

| Pattern | Architecture |
|---------|----------------|
| Public images (MSSQL, Redis, …) | Local pull only |
| Build → integration test / `docker run` | **produce** for build step; tests use local tag |
| `docker compose build && up` | Phase 2: compose-aware shim |

Pulling the **runtime** image from ACR after **produce** is usually smaller than building locally (multi-stage final image vs full build graph on 20 GB disk).

### Registry layout (Orchestra-owned)

```text
{acr}.azurecr.io/
  orchestra-api              ← deploy images (deploy.sh)
  orchestra-worker           ← worker disk source
  orchestra-builds/          ← sandbox ephemeral ONLY
    {jobId}/
      {stepId}:{sha}
```

**Hygiene:**

- Never use consumer `-t` as the ACR repository name.
- Job terminal hook: delete `orchestra-builds/{jobId}/`.
- Lifecycle policy: untagged manifests + max age on `orchestra-builds/**`.

---

## CI vs sandbox

| Surface | Runner | Docker build |
|---------|--------|--------------|
| **GitHub Actions** | `./scripts/validate.sh` → `./orca` or JSR | Local `docker build` in CI runner (or future ACR in CI context) |
| **Worker sandbox** | Pre-push + optional agent | **ACR shim** (planned) |

**CI requirement:** PR workflow must run **`bun install`** before `./scripts/validate.sh` so `./orca` resolves `@orchestra/pipeline` workspace packages. See [deploy-ci.md](deploy-ci.md).

---

## Implementation status

| Item | Status |
|------|--------|
| Remove startup validate gate | ✅ Implemented |
| Sandbox reconcile (`aca sandbox get`) | ✅ Implemented |
| Reconcile on job list | ✅ Implemented |
| `pipeline.step.output` not persisted | ✅ Implemented |
| Project picker on New Job form | ✅ Implemented |
| `TaskRepository.ProjectId` PATCH | ✅ Implemented |
| Push on `agent_end` before shutdown validate | ✅ Implemented (intentional — keep) |
| CI `bun install` before validate | ✅ Implemented |
| Sandbox 2 CPU / 4 GB default | 🔲 Planned |
| Pre-push phase label in web feed | 🔲 Planned |
| Throttled failure tails on step end | 🔲 Planned |
| ACR **verify** docker shim (`--no-push`) | 🔲 Planned |
| ACR **produce** + job cleanup | 🔲 Planned |
| Processor periodic reconcile | 🔲 Optional |
| Worker log capture on failure | 🔲 Optional |

---

## Phased rollout

### Phase 1 — Correctness & UX

1. Sandbox **2 CPU / 4 GB** on create (`AcaSandboxService`).
2. Web feed: **“Pre-push validation”** phase after agent ends.
3. Throttled **`pipeline.step.failed`** (or enriched `step.end`) with output tail on failure.
4. Validate activity heartbeat during long steps (reduce idle suspend).

### Phase 2 — ACR verify shim

1. Validation registry + worker MI + lifecycle on `orchestra-builds/`.
2. **`docker` shim** — `verify` only (`az acr build --no-push`).
3. Dogfood `docker-api` unchanged in yaml; measure shutdown validate time.

### Phase 3 — ACR produce flow

1. Pipeline runner intent inference + env between steps.
2. Shim **produce**: ephemeral push, pull, retag.
3. Job-terminal ACR cleanup in Processor.

### Phase 4 — Polish

- Compose-aware shim
- Pre-warmed worker disk for common Testcontainers bases
- Shared read-only image tarball cache (optional)

---

## Success metrics

| Metric | Baseline (e.g. `ca5e911ec5aa`) | Target |
|--------|------------------------------|--------|
| Agent active time | ~1 min | ~1 min |
| Shutdown validate (web-only change) | ~11 min | **<3 min** with ACR verify |
| Jobs stuck **Running** after sandbox stop | Observed | **0** (reconcile) |
| ACR storage from sandbox builds | N/A | Bounded (no-push + lifecycle + per-job delete) |
| False “hung on docker-api” | Common | Rare (phase + progress) |

---

## Non-goals

- Shared writable `/var/lib/docker` across concurrent sandboxes
- Pushing every validate build to consumer-chosen registry tags
- Requiring `az acr build` in consumer pipeline YAML
- Validate-then-push as default (conflicts with durability principle above)
