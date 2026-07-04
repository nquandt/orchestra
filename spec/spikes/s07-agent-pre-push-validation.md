# Spike S-07: Agent Pre-Push Build/Test Validation

**Date:** 2026-07-03  
**Status:** 🟡 Exploration — strategy only (not implemented)  
**Motivation:** PR #16 shipped compile errors (`Program.cs` brace bug, JS object syntax in C#). GitHub Actions caught them after push; the job had already completed.

---

## Problem

Orchestra agents edit the cloned repo and auto-push on completion. There is no deterministic gate today that mirrors CI before the branch lands on GitHub. Prompt-only guidance ("run build before finishing") is unreliable.

We want: **same checks CI runs, enforced before push**, without requiring Docker inside ACA sandboxes.

---

## What CI runs today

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
| `dotnet build AppHost` | No | Compiles Api, Processor, Shared, Web (via API Dockerfile context) |
| `dotnet test Shared.Tests` | **Yes** (Testcontainers) | Pulls `mcr.microsoft.com/mssql/server` image |

**GHA `ubuntu-latest` has Docker.** ACA sandboxes do **not** expose a Docker daemon to the worker process (no Testcontainers, no `docker build` for deploy validation).

---

## Sandbox capabilities (worker image today)

[`src/Orchestra.Worker/Dockerfile`](../../src/Orchestra.Worker/Dockerfile):

- **Has:** Bun, bash, git, ripgrep, curl, jq, `@orchestra/agent`, `orca` CLI
- **Does not have:** .NET SDK, Node (except via Bun), Docker

Repo is cloned to `/sandbox/repo` (or configured `repoDir`). Agent cwd is the clone.

---

## Options considered

### A. Prompt-only ("run validate before you finish")

- **Pros:** Zero infra change
- **Cons:** Non-deterministic; PR #16 proves agents skip or mis-run checks
- **Verdict:** Useful as *supplement*, not as gate

### B. Post-push CI poll (block job success until GitHub Checks green)

Worker pushes → polls GitHub Checks API → only emits `worker.completed` when CI passes (or fails job after timeout).

- **Pros:** Exact parity with CI including Testcontainers; no sandbox Docker
- **Cons:** Async (minutes), needs PAT with `checks:read`, race with multiple pushes, poor UX (job "running" while waiting), doesn't prevent broken push
- **Verdict:** Good **belt-and-suspenders** after merge, not primary pre-push gate

### C. API-side validation container

API receives "validate this branch" → runs build in API/processor container (has .NET SDK) after fetching branch.

- **Pros:** Full SDK, could run Docker if API had socket (it doesn't in ACA)
- **Cons:** Complex (git fetch, worktree, concurrent jobs), duplicates worker repo state, latency
- **Verdict:** Overkill for v1

### D. Pre-push gate in worker + .NET SDK in worker image (recommended core)

Add .NET 10 SDK to worker Dockerfile. Before `pushBranchIfChanged` in [`gracefulShutdown`](../../src/Orchestra.Worker/src/worker.ts), run a repo script:

```bash
./scripts/validate.sh --no-docker
```

Script mirrors CI but skips Testcontainers when `ORCHESTRA_SKIP_DOCKER=1` (default in sandbox).

- **Pros:** Deterministic, synchronous, fails job before bad code is pushed, same commands as CI (build path)
- **Cons:** Larger worker image (~400MB SDK), adds 1–3 min to job tail, Testcontainers tests still CI-only unless split
- **Verdict:** **Primary recommendation**

### E. Lightweight compile-only (no tests in sandbox)

Only `dotnet build AppHost` — would have caught PR #16 errors.

- **Pros:** Faster than full test run
- **Cons:** Misses test regressions
- **Verdict:** Accept as **minimum bar** inside D; full D runs unit tests that don't need Docker

---

## Recommended phased plan

### Phase 1 — Shared validate script + CI alignment (small PR)

1. Add [`scripts/validate.sh`](../../scripts/validate.sh):
   - `bun install` (repo root)
   - `dotnet restore` + `dotnet build` AppHost
   - `dotnet test Shared.Tests` with env gate:
     - `ORCHESTRA_SKIP_DOCKER=1` → skip `[Trait("Category", "Docker")]` / `SqlServerFixture` tests
     - default (CI) → run all tests
2. Point `ci-pr.yml` at `./scripts/validate.sh` so CI and local/sandbox use one entry point.
3. Document in `AGENTS.md`: agents should run `./scripts/validate.sh` before ending a turn that touched C#/TS.

**Catches:** compile errors, pure unit tests. **Does not catch:** Testcontainers regressions (still CI).

### Phase 2 — Worker hard gate (deterministic)

1. Install .NET 10 SDK in worker Dockerfile (Microsoft apt repo or `dotnet-install.sh`).
2. New module `src/Orchestra.Worker/src/validate.ts`:
   - Runs `./scripts/validate.sh --no-docker` in `repoDir`
   - Streams stdout/stderr to job events (`validation.start` / `validation.end`)
   - On non-zero exit: set handoff error, **skip push**, emit `worker.completed` with failed status
3. Hook in `gracefulShutdown` **before** `pushBranchIfChanged`.
4. Opt-out env `ORCHESTRA_SKIP_VALIDATION=1` for emergency / non-code jobs (orchestration-only prompts).

**Catches:** Same as Phase 1, before any git push.

### Phase 3 — Optional post-push CI watch (async)

After successful push, optionally poll GitHub check run for branch PR (if repo is GitHub + token present). If CI fails within N minutes, append task note / reopen task — does not revert push.

---

## Test split for `--no-docker`

Today `Orchestra.Shared.Tests` uses Testcontainers via shared `SqlServerFixture`. For sandbox runs:

```csharp
// Skip when ORCHESTRA_SKIP_DOCKER=1
public sealed class RequiresDockerFact : FactAttribute { ... }
```

Or xUnit `Skip` in fixture constructor when env set. **All Docker tests must use the attribute/collection** so `--no-docker` is honest.

Remaining SQLite-based tests can run in sandbox until migrated (see AGENTS.md Tests TODO).

---

## Worker image size / cold start

| Addition | Approx impact |
|----------|----------------|
| .NET 10 SDK | +350–500 MB image |
| First `dotnet restore` per job | 30–90s (cache in `/sandbox` ephemeral — no cross-job cache unless we mount) |

Mitigations:

- Run `dotnet restore` once after clone in bootstrap (warm packages under repo `.nuget` or `NUGET_PACKAGES=/sandbox/.nuget`)
- Compile-only mode flag for orchestration-only jobs (`ORCHESTRA_VALIDATION=build-only`)

---

## Hook point (code)

```
worker.ts gracefulShutdown()
  ├─ validateRepo()          ← NEW (Phase 2)
  ├─ pushBranchIfChanged()   ← existing
  ├─ buildHandoffObject()
  └─ emit worker.completed
```

Prompt directive (Phase 1, optional Phase 2 reinforcement):

> Before your final turn, run `./scripts/validate.sh` from the repo root. If it fails, fix errors before stopping.

---

## Decision summary

| Approach | Deterministic | Catches PR #16 class | Needs sandbox Docker |
|----------|---------------|----------------------|----------------------|
| Prompt only | ❌ | ❌ | No |
| Post-push CI poll | ⚠️ async | ✅ | No |
| Worker + SDK + validate.sh | ✅ | ✅ (build); ⚠️ tests partial | No |
| Full test parity in sandbox | ✅ | ✅ | **Yes** (not available) |

**Recommendation:** Implement **Phase 1 + Phase 2**. Keep Testcontainers on GHA only; treat green CI as required for merge (already true). Phase 3 optional for alerting, not blocking push.

---

## Immediate fix (PR #16)

Compile fixes on branch `orchestra/bcb9f7cc8d72`:

- `Orchestra.Processor/Program.cs` — restore `if (!appended)` terminal redelivery block; `cancelJob` rename
- `Orchestra.Api/Program.cs` — `{ type = "cancel" }` (C# anonymous type, not JS)

These were agent-introduced regressions on `main` before the MessagePack commit; CI failed on the PR branch that merged them.

---

## Open questions

1. **Per-repo validate config** — monorepos may need `.orchestra/validate.yaml` (build project path, skip flags). Orchestra repo uses AppHost.
2. **Frontend-only changes** — `bun run build` in `Orchestra.Web`? CI today doesn't run it separately (bundled in API Docker build). Consider adding `bun run build` to validate.sh.
3. **Fail vs warn** — should validation failure block push always, or only when `ORCHESTRA_VALIDATION=strict` (default strict)?
