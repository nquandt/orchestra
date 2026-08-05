# OpenSpec: Harness and mode selection per job/session

**Status:** 🟢 Delivered — 2026-08-05. Migration 003 applied to a live local database; 13/13 on `scripts/verify-agent-modes.sh`.
**Owner:** Orchestra platform (API / Data / Worker / Web)
**Date:** 2026-08-05

One migration, both columns — `AgentMode` was not deferred, so there is no second migration to
amend. Migrations are immutable once applied (AGENTS.md § Database Migrations).

## Summary

Make **which agent harness** and **which agent mode** a per-job/per-session choice, persisted on the `Jobs` row and plumbed to the sandbox the same way `Model` already is. This is the platform half of [acp-harness.md](acp-harness.md) and [agent-modes.md](agent-modes.md) — those two specify the runtime; this one specifies how a caller asks for it and how the answer reaches the worker.

Deliberately unremarkable. `Model` is already a free-form string on `Jobs`, chosen at creation, injected as `JOB_MODEL`, and resolved inside the sandbox against whatever deployments exist. Harness and mode are the same shape of thing, and copying that shape is the point.

## Problem

- `Jobs` has no harness axis at all — `AgentHarness` is constructed unconditionally at `Worker/src/worker.ts:89`.
- `CreateSessionRequest` (`Api/Dtos.cs:10`) lets a caller pass repo, branch, prompt, model, project, credential and title. There is nowhere to say "run this in plan mode", which is the concrete thing a workshop attendee needs.
- Sessions and jobs share one table (`-- A session is a Jobs row with SessionKind='remote'. There is no sessions table.`, `001_baseline.sql:201`), so one column pair serves both surfaces — but both request DTOs and both endpoints need the field.

## Goals

- Two nullable columns on `Jobs`, NULL meaning today's behavior, so every existing row and every existing caller stays correct without a backfill.
- Selectable at creation from the web, the CLI and the API.
- Mode additionally switchable mid-session ([agent-modes.md](agent-modes.md)); **harness is not** — it is a process that is already running.
- The registry that maps a harness id to a binary lives in the Worker, not the database. Adding a supported harness is a code change with a test, not a row someone can type.

## Non-goals

- Per-project default harness. `Projects.DefaultModel` / `DefaultMode` (`001_baseline.sql:134-135`) is the obvious precedent and this is the obvious follow-up, but it is not needed to make the feature work and adds a resolution-order question. Noted, not built.
- Per-user harness preference (`UserPreferences`, migration 002).
- Validating at the API that a harness id is installed in the image. The API does not know what image a sandbox will run; the worker fails loudly instead. Same posture as `Model`.

## Schema

Migration **`003_harness_and_mode.sql`** (head is `002_user_preferences.sql`). Forward-only and immutable per AGENTS.md; idempotent guards in migration 002's style; portable SQL flavour per `001_baseline.sql:16-17`.

```sql
-- Which agent runs, and under what mode. Both NULL on every existing row, and NULL means
-- exactly today's behavior: the built-in @orchestra/agent harness with the full tool set.
--
-- Harness is a free string resolved inside the sandbox against a worker-side registry, for the
-- same reason Model is a free string resolved against Foundry deployments: the API cannot know
-- what a given worker image has installed, and a FK to a table of harness names would be a
-- deployment-ordering problem with no upside.
IF COL_LENGTH('Jobs', 'Harness') IS NULL
BEGIN
    ALTER TABLE Jobs ADD Harness NVARCHAR(64) NULL;    -- NULL | 'orca' | 'opencode' | 'copilot'
END

IF COL_LENGTH('Jobs', 'AgentMode') IS NULL
BEGIN
    ALTER TABLE Jobs ADD AgentMode NVARCHAR(32) NULL;  -- NULL | 'agent' | 'plan' | 'ask'
END
```

`AgentMode` is stored as the *starting* mode. Mid-session switches are transcript events (`harness.mode_changed`), not writes to this column — the column records what was asked for at creation, and the event log records what happened, which is the split the codebase already uses everywhere else.

**Migration 002 also settles the resolution-timing question**, and its reasoning transfers verbatim: *"The resolved answer is recorded on the job, not read live when the sandbox starts"* — because the Processor provisions some time later and cannot consult the requester, and because a default changed mid-flight must not retroactively change a running session. Resolve harness and mode at creation, write them to the row.

## Plumbing

`AutoPush` (migration 002) is a complete worked example of this exact change. Copy its path:

| # | Layer | File |
|---|---|---|
| 1 | Migration | `Data/Migrations/SqlServer/003_harness_and_mode.sql` |
| 2 | Model | `Domain/Models/Job.cs` — `Harness`, `AgentMode` |
| 3 | Repo | `Data/Data/JobRepository.cs:167-177` INSERT column list (Dapper binds by property name) + SELECT projections |
| 4 | DTOs | `Api/Dtos.cs` — `CreateSessionRequest`, `CreateJobRequest`, `SessionResponse` |
| 5 | Endpoints | `Api/Endpoints/SessionEndpoints.cs:109-131`, `JobEndpoints.cs` — validate + set on `new Job { … }` |
| 6 | Sandbox env | `Orchestration/Services/AcaSandboxService.cs` (`AddEnv`, ~:195-222) **and** `DockerSandboxService.cs:45-135` — `ORCHESTRA_HARNESS`, `ORCHESTRA_AGENT_MODE` |
| 7 | Worker config | `Worker/src/config.ts:106-177` |
| 8 | Harness config | `Harness/src/types.ts` — `HarnessConfig.harness`, `.agentMode` |
| 9 | Contract + web | `scripts/generate-api-types.sh`, `Web/src/services/api.ts` |

Both sandbox services in step 6, not one. They drift independently and the local stack is the regression loop (ADR-19).

**Validation is at the API for mode, at the worker for harness.** `AgentMode` is a closed set — reject an unknown value with 400. `Harness` is open — the API stores what it is given and the worker fails the job with a clear `harness.error` naming the unknown id if its registry has no entry. Mirrors `Model` exactly, and keeps the API from needing to know what is installed in an image it does not choose.

## Worker registry

```typescript
// Orchestra.Worker/src/harness-registry.ts
interface HarnessSpec { binary: string; args: string[]; env: (cfg: Config) => Record<string, string>; }
```

| id | binary | notes |
|---|---|---|
| `orca` (or NULL) | — | built-in `AgentHarness`; no subprocess |
| `opencode` | `opencode` | `acp`; provider config file written to scratch |
| `copilot` | `copilot` | `--acp`; `COPILOT_PROVIDER_*` env |

Consumed by `createSessionRuntime()` ([acp-harness.md](acp-harness.md)). The asymmetry between opencode's config file and Copilot's env vars is exactly what the `env` thunk absorbs.

## Web UI

- **Harness picker** — session creation only, beside the existing model `<Select>` at `pages/NewSessionPage.tsx:132`. Options come from a new `GET /api/harnesses` (static list from config) so the UI does not hardcode what the deployment supports. Default `orca`, preselected.
- **Mode picker** — also on the create page, and switchable mid-session via the composer control specified in [agent-modes.md](agent-modes.md).
- **Session metadata row** — show the harness beside the model at `SessionView.tsx:400-403`, which already renders model as read-only text. A session running a non-default agent should say so; otherwise a confusing transcript has no visible explanation.
- Both pickers respect `canSteer` / `isOwner` (`SessionView.tsx:149-150`) where they appear post-creation.

## Requirements — implementation

- [x] 1. Migration `003_harness_and_mode.sql`, guards in 002's style. Verified applying cleanly to an already-migrated local database (`Scripts applied: 1`).
- [x] 2. Steps 2–9 of the plumbing table, **including both sandbox services**. Both inject only when set: an empty `ORCHESTRA_HARNESS` and an absent one must mean the same thing, or the registry lookup takes a different branch than every existing job takes.
- [x] 3. `harness-registry.ts` + the executor factory. `worker.ts:89` needed **no change** — the factory is `AgentHarness`'s default and reads `cfg.harness`, so the worker never learns that more than one harness kind exists.
- [x] 4. `GET /api/harnesses`; `--harness`/`--mode` on `orca job create`; **`orca session mode`** for the switch endpoint. (`orca session create` does not exist — the CLI has no session-creation command to extend.)
- [x] 5. Web: pickers on `NewSessionPage` (the harness picker renders only when the deployment advertises more than one), harness in the session metadata row when it is not the default.
- [x] 6. `api-types.ts` regenerated.
- [x] 7. Tests:
  - `HarnessColumnRoundTripTests` (Testcontainers, real DbUp) — both columns round-trip, **and a row inserted without them reads back NULL** and resolves to `orca`/`agent`. That second test is the one that proves nothing existing broke.
  - `HarnessRegistryConformanceTests` — reads `harness-registry.ts` and fails if the C# catalog disagrees. Two lists in two languages drift silently, and the drift presents as a picker offering an agent the worker cannot start.
  - `scripts/verify-agent-modes.sh` — 13 API-level assertions, wired into `.github/workflows/local-stack.yml`.
  - [ ] Playwright cover for the mode control and Plan tab. **Not done** — the existing `session-view.spec.ts` covers the transcript, and extending it wants a session in a known mode, which is a fixture change rather than a test change. The `pageerror` listener already covers the new components loading.

### Answered while building

**Q-03 is real and now concrete.** `Jobs.InputTokens`/`CostUsd` read 0 for an ACP session, because
usage is reported through `@orchestra/agent`'s provider and an external agent's is not. For
`orca-acp` this is harmless — it is still our provider inside the subprocess, it simply reports into
the subprocess's own process. For opencode it is a governance control that fails open, which is the
ADR-19 signature. ACP v1 has a `usage_update` session update; wiring it is the obvious answer and
belongs with phase 3.
8. Deploy note: migrations run on API startup, so `./deploy.sh --api --processor`, **API first** (AGENTS.md:165).

## Open questions

| # | Question |
|---|---------|
| Q-01 | Per-project default harness/mode via `Projects.DefaultModel`/`DefaultMode`'s precedent — and if so, what is the resolution order against a per-user preference (migration 002 established user → deployment default for `AutoPush`)? |
| Q-02 | Should a tenant be able to *restrict* the harness list — e.g. a dedicated tenant that forbids anything but `orca`? Fits [access-control.md](access-control.md)'s capability model (`harness.use:<id>`) but is governance, not selection. |
| Q-03 | Does `Harness` belong in the spend/limits accounting ([limits-and-concurrency.md](../limits-and-concurrency.md))? An external agent's token usage is not reported through `@orchestra/agent`, so `Jobs.InputTokens`/`CostUsd` would silently read 0 for ACP sessions — a governance control that fails open, which is exactly the ADR-19 failure signature. |

## Related docs

- [acp-harness.md](acp-harness.md) · [agent-modes.md](agent-modes.md)
- [../decisions.md](../decisions.md) — ADR-20
- [../api-processor-boundary.md](../api-processor-boundary.md) — why creation is direct and provisioning is not
