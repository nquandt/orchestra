# API ↔ Processor Boundary

> **Status: partially implemented — alignment spec (2026-07).**  
> Defines which operations the **API** may perform directly vs which must flow through the **Processor** via Service Bus. Complements [task-job-lifecycle.md](task-job-lifecycle.md) and [events-and-git.md](events-and-git.md).

See also: [architecture.md](architecture.md), [worker-sdk.md](worker-sdk.md), [decisions.md](decisions.md) ADR-11.

---

## Problem

Orchestra has two runtime services that both touch jobs, tasks, sandboxes, and PRs:

| Service | Role |
|---------|------|
| **Orchestra.Api** | HTTP surface for UI/CLI; auth; CRUD; provisions sandboxes for interactive runs |
| **Orchestra.Processor** | Consumes `job-events`; persists events; job/task lifecycle; PR pipeline; sandbox cleanup |

Several code paths today **duplicate** Processor logic in the API (cancel, manual PR, reconcile, summary). That causes inconsistent outcomes — e.g. tasks stuck `InReview` when manual PR refresh is not triggered while worker events flow normally through Processor.

This document is the **contract** for tightening that boundary without blocking low-latency human actions.

---

## Design principle

```
Tasks hold intent; jobs hold execution.
API publishes triggers; Processor owns reactive side effects.
```

| Question | Answer |
|----------|--------|
| Is this a **read or simple CRUD** write? | API → SQL directly |
| Must a **live worker** receive input now? | API → `job-commands` → worker |
| Is the user clicking **Run** and waiting for a sandbox? | API → SQL + provision (acceptable direct path) |
| Did **something already happen** and we need to update durable state (task status, PR columns, cleanup)? | API publishes to `job-events` → **Processor only** executes side effects |

**Processor is the single handler** for reactive consequences. API, webhooks, lazy UI refresh, and future scheduler are **interchangeable triggers** — not second implementations.

---

## What Service Bus is (and is not)

Service Bus is **not** the job queue for “put this agent work on the board” in the current MVP.

| Queue | Direction | Purpose |
|-------|-----------|---------|
| **`job-events`** | Worker → Processor; API/Processor publish **triggers** | Agent stream, lifecycle, PR pipeline, (future) provision requests |
| **`job-commands`** | API → Worker | steer, follow-up, cancel, HITL while sandbox is live |

**Job / task “enqueue” today:**

1. API writes `Jobs` row (`Queued`) and `AgentTask` assignment in SQL.
2. API calls `JobProvisioningService` → ACA/Docker sandbox with env (including `SERVICE_BUS_CONNECTION` for the worker).
3. Worker publishes agent events to `job-events`; Processor consumes them.

Workers never dequeue “run this job” from Service Bus. SB carries **events and live commands**, not the primary scheduling mechanism for interactive runs.

---

## Responsibility matrix

### Stay in API (direct)

| Operation | Mechanism | Rationale |
|-----------|-----------|-----------|
| Task/project/job **CRUD** | SQL | UI/CLI reads and edits; no side-effect chain |
| **Auth** (Entra JWT) | API middleware | Edge concern |
| **Human overrides** | `POST /api/tasks/{id}/complete`, `/fail`, PATCH status | Spec: Task Board always allows manual Complete/Fail regardless of PR |
| **Interactive run** | `POST /api/jobs`, `POST /api/tasks/{id}/run` → SQL + `JobProvisioningService` | User waits; low latency matters |
| **Live worker control** | `POST …/steer`, `/follow-up`, `/hitl/respond` → `job-commands` | Must reach running `worker.mjs` session |
| **Repo/branch/credential helpers** | HTTP to git host / KV config | Read-only or setup; no job lifecycle |
| **SSE / event feed reads** | SQL poll | Presentation layer |

### API publishes trigger only (Processor executes)

| Trigger | Publisher | Processor handler | Side effects (Processor only) |
|---------|-----------|-------------------|-------------------------------|
| `pr.status-check` | API manual refresh (`POST /api/tasks/refresh-pr`, per-task refresh); Processor after `pr.created` | `PrEventHandler.HandleStatusCheckAsync` | Poll GitHub/ADO; `pr.merged` / `pr.closed` / `pr.status-checked`; update `Jobs.PrStatus`; `TaskLifecycle` |
| `pr.merged` / `pr.closed` | (future) webhooks → API validates → publish | `PrEventHandler.OnPrMergedAsync` / `OnPrClosedAsync` | Task → `Completed` / `Failed`; unlock dependents |
| `job.cancelled` | **(target)** API `DELETE /api/jobs/{id}` publishes instead of inline sync | **(target)** new handler | `TaskLifecycle.SyncFromJobAsync`; sandbox delete |
| `job.provision` | **(future)** scheduler bulk run | **(target)** provision + caps | Same as `JobProvisioningService` but centralized |
| Worker terminal events | Worker → `job-events` | `JobEventProcessor` lifecycle | Job terminal; auto-PR; task sync; sandbox delete; summary |

### Must NOT run in API (target state)

| Anti-pattern (today) | Target |
|----------------------|--------|
| API polls GitHub/ADO for PR status | Publish `pr.status-check` only |
| API calls `TaskLifecycle` after job terminal/cancel | Processor only (or publish event first) |
| API deletes sandbox on normal job completion | Processor after terminal event |
| API runs `JobSummarizer` on terminal path | Processor (API may keep on-demand **regenerate** for admin) |
| Silent no-op when `JobEventPublisher.IsConfigured == false` | Startup log + explicit API error on trigger endpoints |

---

## Current implementation gaps

Tracked inconsistencies between this spec and code (as of 2026-07):

| # | Gap | Current behavior | Target |
|---|-----|------------------|--------|
| G-01 | API Service Bus client | Manual `ServiceBusClient` rejected some Aspire connection formats → PR refresh no-op | Use `AddAzureServiceBusClient("messaging")` (same as Processor); log enabled/disabled at startup |
| G-02 | `DELETE /api/jobs/{id}` | Inline SQL cancel + sandbox delete + `TaskLifecycle.SyncFromJobAsync` | Publish `job.cancelled` (or terminal shim); Processor owns task sync + cleanup |
| G-03 | `POST /api/jobs/{id}/pr` | Inline `JobPullRequestService.TryCreateAsync`; may skip Processor follow-up | After `pr.created`, always publish `pr.status-check` via `job-events` (same as auto-PR path) |
| G-04 | `POST /api/jobs/{id}/reconcile` | API heals job row inline | Acceptable for **read-path heal** on `GET`; mutating reconcile should prefer Processor or document as admin-only |
| G-05 | `POST /api/jobs/{id}/regenerate-summary` | API runs `JobSummarizer` inline | Keep as explicit admin action; do not duplicate on terminal path |
| G-06 | `refresh-pr` errors | All failures returned as “no open PR” | Distinguish `Service Bus not configured` vs job not eligible |
| G-07 | PR refresh observability | No user-visible feedback when enqueue skipped | Task Board **Refresh PRs** button + `enqueued` count in API response |
| G-08 | No background PR scheduler | Re-poll only when Task Board open or one-shot at `pr.created` | P4: webhook + optional scheduled stale check (Processor) |

---

## Event catalog (boundary-relevant)

### Existing

| Event | Typical publisher | Processor effect |
|-------|-------------------|----------------|
| `worker.*`, `agent_*`, `git.branch-pushed`, `job.handoff` | Worker | Persist; optional job row patches; no task terminal sync until terminal |
| `worker.completed`, `worker.error`, `shim_event` | Worker | Job terminal; auto-PR; `TaskLifecycle.SyncFromJobAsync`; sandbox delete; summary |
| `pr.created` | API or Processor (auto-PR) | Persist; should enqueue `pr.status-check` |
| `pr.status-check` | API (lazy), Processor (`pr.created` follow-up) | Poll provider; branch to merged/closed/checked |
| `pr.merged`, `pr.closed` | Processor (from status-check) | Task status; job `PrStatus` |
| `pr.status-checked` | Processor | Audit only; PR still open |

### Proposed

| Event | Publisher | Payload | Processor effect |
|-------|-----------|---------|------------------|
| `job.cancelled` | API `DELETE /api/jobs/{id}` | `{ jobId, reason?, requestedBy? }` | Job → `Cancelled`; `TaskLifecycle`; sandbox delete if running |
| `job.provision` | **(future)** scheduler / bulk API | `{ jobId }` or `{ taskId }` | `JobProvisioningService` equivalent; respect caps |
| `pr.webhook` | **(future)** API webhook endpoints | normalized `{ prId, state, repo }` | Resolve job; emit `pr.merged` or `pr.closed` without poll |

---

## Phased implementation

### P0 — Fix trigger path (no architecture move)

**Goal:** API can publish `pr.status-check`; Task Board polling unblocks `InReview` → `Completed`.

| Item | Change |
|------|--------|
| P0-1 | API: `AddAzureServiceBusClient("messaging")` + startup log |
| P0-2 | API: `refresh-pr` returns 503/Problem when SB publisher disabled |
| P0-3 | Deploy: `./deploy.sh --api` |
| P0-4 | Verify: `orca job refresh-pr <id>` → 202; Processor logs `pr.status-check`; merged PR → task `Completed` |

**Acceptance:**

- [ ] API log line: `Service Bus publisher enabled`
- [ ] `POST /api/tasks/refresh-pr` (or Task Board button) with `InReview` tasks results in Processor processing `pr.status-check` with `source: manual-refresh`
- [ ] After GitHub merge, task moves to `Completed` within one Task Board poll cycle (~5s) + Processor latency

### P1 — Unify PR create follow-up

**Goal:** Manual and auto PR creation share one downstream path.

| Item | Change |
|------|--------|
| P1-1 | `POST /api/jobs/{id}/pr`: after successful create, publish `pr.status-check` with `force: true` (do not rely on inline `PrEventHandler` alone if `tasks` scope differs) |
| P1-2 | Ensure `pr.created` persisted before publish (ordering) |
| P1-3 | Processor remains sole poller |

**Acceptance:**

- [ ] Manual PR from UI → `pr.created` event → `pr.status-check` → task `InReview` if commits + task link
- [ ] Same job events sequence as auto-PR path

### P2 — Cancel via event

**Goal:** Remove duplicate task-sync path on cancel.

| Item | Change |
|------|--------|
| P2-1 | `DELETE /api/jobs/{id}`: publish `job.cancelled`; return 202 or 200 after SQL mark **or** let Processor set terminal |
| P2-2 | Processor: handle `job.cancelled` — idempotent with existing terminal rules |
| P2-3 | API: optional fast path — send `cancel` on `job-commands` if job `Running` |

**Acceptance:**

- [ ] Cancel active job → task returns to `Ready` (or mode-appropriate state) via Processor only
- [ ] Redelivered `job.cancelled` does not double-delete sandbox

### P3 — Scheduler provision via Processor

**Goal:** Bulk/automated runs do not bypass caps or duplicate provision logic.

| Item | Change |
|------|--------|
| P3-1 | Scheduler publishes `job.provision` (or `task.run` expanded) to `job-events` |
| P3-2 | Processor invokes shared provision helper (extract from `JobProvisioningService` or call shared service) |
| P3-3 | Interactive `POST /api/tasks/{id}/run` **may** keep direct provision for latency (documented exception) |

**Acceptance:**

- [ ] Scheduler and human Run share provisioning code; only entry path differs
- [ ] Concurrency caps enforced in one place

### P4 — Webhooks + scheduled stale PR check

**Goal:** PR resolution without requiring Task Board to be open.

| Item | Change |
|------|--------|
| P4-1 | `POST /webhooks/github`, `/webhooks/ado` → validate → publish `pr.merged` / `pr.closed` |
| P4-2 | Optional Processor timer or ACA job: `pr.status-check` for jobs where `PrStatus = open` and `PrStatusCheckedAt` > TTL |
| P4-3 | Poll remains fallback |

See [events-and-git.md](events-and-git.md) § PR status pipeline.

---

## API endpoint classification

Quick reference for implementers:

| Endpoint | Class | Notes |
|----------|-------|-------|
| `GET/POST/PATCH /api/tasks*` | **Direct CRUD** | `GET` is read-only (no PR side effects) |
| `POST /api/tasks/refresh-pr` | **Trigger** | Bulk PR status check for filtered tasks |
| `POST /api/tasks/{id}/refresh-pr` | **Trigger** | Single-task PR status check |
| `POST /api/tasks/{id}/run` | **Direct provision** | Exception for interactive latency |
| `POST /api/tasks/{id}/complete\|fail` | **Direct override** | Human override |
| `POST /api/jobs` | **Direct provision** | Ad-hoc jobs |
| `DELETE /api/jobs/{id}` | **→ P2 trigger** | Today: direct; target: `job.cancelled` |
| `POST /api/jobs/{id}/pr` | **→ P1 hybrid** | Create inline OK; follow-up via SB |
| `POST /api/jobs/{id}/refresh-pr` | **Trigger** | Publish only |
| `POST /api/jobs/{id}/steer\|follow-up\|hitl/*` | **job-commands** | Live worker |
| `POST /api/jobs/{id}/reconcile` | **Admin heal** | Document; prefer read-time reconcile |
| `POST /api/jobs/{id}/regenerate-summary` | **Admin** | On-demand only |
| `GET /api/jobs/{id}/events` | **Direct read** | SQL |

---

## Testing & verification

| Scenario | How to verify |
|----------|----------------|
| Manual PR refresh | Task Board **Refresh PRs** or `orca task refresh-pr --status InReview`; Processor logs `manual-refresh`; after merge on GitHub, task → `Completed` |
| SB disabled | API startup log `disabled`; `refresh-pr` returns explicit SB error |
| Cancel idempotency | `DELETE` same job twice / redelivered event → one sandbox delete, stable task status |
| Manual PR | `POST /pr` → `pr.created` + `pr.status-check` in `JobEvents` |
| No API poll | API never calls `PullRequestService.GetPullRequestStatusAsync` except via future misconfiguration grep in CI |

---

## Related code

| Area | Path |
|------|------|
| API SB registration | `src/Orchestra.Api/Program.cs` |
| Lazy refresh | `src/Orchestra.Shared/Services/TaskPrRefreshService.cs` |
| PR pipeline | `src/Orchestra.Shared/Services/PrEventHandler.cs` |
| Processor consumer | `src/Orchestra.Processor/Program.cs` (`JobEventProcessor`) |
| Task sync | `src/Orchestra.Shared/Services/TaskLifecycle.cs` |
| Provision | `src/Orchestra.Api/Services/JobProvisioningService.cs` |
| Publisher | `src/Orchestra.Shared/Messaging/JobEventPublisher.cs` |

---

## Open questions

| # | Question | Default bias |
|---|----------|--------------|
| BP-01 | Should interactive `POST /tasks/{id}/run` move to `job.provision` event for absolute consistency? | **No** for P3 — keep direct unless latency budget allows |
| BP-02 | Should `GET /api/tasks` enqueue checks for **all** tasks in list or only `InReview`? | Only eligible per `ShouldCheckPrForTask` |
| BP-03 | `job.cancelled` vs reusing `worker.error` shim? | Dedicated event for clarity |
| BP-04 | Does API need `job-events` **send** RBAC separate from Processor receive? | Same namespace; both need Data Sender; verify MI roles on deploy |
