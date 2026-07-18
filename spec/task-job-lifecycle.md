# Task ↔ Job Lifecycle

> **Status: partially implemented (P1 + PR merge gate).**  
> Defines how **tasks** (durable intent) trigger **jobs** (ephemeral sandboxes), how many links are allowed, and what happens at git/PR boundaries.

See also: [tasks.md](tasks.md) (graph + scheduler), [limits-and-concurrency.md](limits-and-concurrency.md) (caps + modes), [events-and-git.md](events-and-git.md) (branches + PRs).

---

## Current state (implemented)

| Link | Direction | Field / convention | Notes |
|------|-----------|-------------------|--------|
| Job executes task | Job → Task | `Job.TaskId` | Set when provisioning from a task (not wired yet) |
| Task’s active run | Task → Job | `AgentTask.AssignedJobId` | One slot; PATCH-able but scheduler should own it |
| Task spawned by agent | Task → Job (provenance) | `CreatedBy = agent:{jobId}` | UI links back to source job |
| Sandbox context | Job → env | `ORCA_TASK_ID`, `ORCA_PROJECT_ID` | Injected when `Job.TaskId` / `ProjectId` set |

**Implemented:** event-driven scheduler with global/project caps (ADR-15), `POST /api/tasks/{id}/run`, job terminal → task sync, PR merge gate (`InReview` → `Completed` via events pipeline), failure follow-up tasks.

---

## Design principle

**Tasks hold intent; jobs hold execution.**

- A task can outlive many jobs (retries, follow-ups, re-runs after human edit).
- A job should have **at most one primary task** (`Job.TaskId`).
- An agent job may create **many child tasks** (`CreatedBy = agent:{jobId}`) — that is fan-out, not “multiple triggers for one task.”

---

## Triggering jobs from tasks

### Who may trigger

| Actor | Allowed | Mechanism |
|-------|---------|-----------|
| **Scheduler** | Yes (primary) | Picks `Ready` tasks, provisions sandbox, sets `Job.TaskId` + `AssignedJobId` |
| **Human (Task Board)** | Yes | `POST /api/tasks/{id}/run` — same code path as scheduler |
| **Agent in sandbox** | No direct job spawn | Uses `orca task create` / `complete` / `fail`; scheduler starts jobs |
| **Agent** | No | Must not call `POST /api/jobs` for sibling work (use tasks) |

### Planned API

```http
POST /api/tasks/{taskId}/run
  → validates: status ∈ { Ready, WaitingHuman (after approve) }
  → creates Job { TaskId, ProjectId, RepoUrl, Branch, Prompt ← task.description, Model ← role/project default }
  → task.status = Assigned, task.assignedJobId = job.id, task.startedAt ??= now
  → provisions sandbox (async, same as ad-hoc job create)
  → emits task.job-started

GET /api/tasks/{taskId}/jobs
  → all jobs where Job.TaskId = taskId (history, newest first)
```

Scheduler loop is the same operation in bulk (respecting caps from [limits-and-concurrency.md](limits-and-concurrency.md)).

### Prompt assembly for task-linked jobs

```
[System] Role: {task.roleId or project default}
[System] Task {task.id}: {task.title}
{task.description}
[Optional] Parent task result summaries (P2)
[Optional] Dependency task artifacts / PR links (P2)
```

---

## Multiple jobs per task — allowed?

### Concurrent jobs on one task

**No.** At most **one active job** per task.

| Rule | Rationale |
|------|-----------|
| `AssignedJobId` is singular | One agent session, one branch namespace (`orchestra/{jobId}` today; `orchestra/{taskId}/…` future) |
| Re-trigger while `Assigned` + job `Running` | **409 Conflict** — cancel job first or wait |
| Re-trigger while `Assigned` + job terminal | Allowed → new job (retry / human “Run again”) |

Enforcement (scheduler + API):

1. Before provision: `task.status` must be `Ready` or explicitly `Assigned` with **no** live job (`job.status` ∉ {Queued, Provisioning, Running, Paused, WaitingHuman}).
2. Index: `Jobs(TaskId, Status)` for “active job for task” queries.
3. Event idempotency: `task.job-started` includes `{ taskId, jobId, attempt }`.

### Sequential jobs per task (retries & re-runs)

**Yes.** A task may have **many jobs over time**.

```
Task t-001  Ready
  → Job j-a  (failed)     task → Failed or Ready (retry policy)
  → Job j-b  (completed)  task → WaitingHuman | Completed
  → Job j-c  (human "Run again" after editing description)
```

Store history via `Job.TaskId` (query all jobs for task). Optional later: `TaskJobRuns` table with `trigger: scheduler | human | retry`.

### Multiple tasks triggering one job

**No.** One job, one `TaskId`. Integrator work is **one task** whose dependencies are other **completed** tasks — not multiple tasks sharing a sandbox.

---

## Job completion → task status

When `worker.completed` / Processor updates job to terminal state:

| Job outcome | Condition | Task transition |
|-------------|-----------|-----------------|
| `Completed` | Linked job (`Job.TaskId`) with pushed commits (`GitCommitSha`) | `InReview` — wait for PR merge in provider |
| `Completed` | `auto-continue`, no PR gate | `Completed` — unlock dependents |
| `Completed` | `wait-for-human`, no PR gate | `WaitingHuman` — human approves on Task Board |
| `Failed` | any | `Failed` — human may `retry` → `Ready` + new job |
| `Cancelled` | any | `Ready` (retry) |

**PR merge gate:** task-linked jobs with mergeable commits use `completionGate: pr-merged` (heuristic today; project policy P2). Agent finished ≠ work landed in trunk.

**Job `WaitingHuman`:** task stays `Assigned` (same job, same sandbox). HITL is job-layer; task board shows “blocked on job” link.

**Autonomous job exit (`Paused` → worker exits → `Completed`):** treat as job `Completed` row above — do **not** leave task stuck in `Assigned`.

Implementation: Processor calls `TaskLifecycle.SyncFromJobAsync` when `job.TaskId` is set.

### In-session validation retry (implemented 2026-07-10)

Before a validation failure ever becomes a *job* failure, the worker retries in-session. When the agent reaches full completion (the harness idle wait expires with no follow-up), the worker runs the pre-push validation gate (`.orchestra/pipeline.yaml` `validate`) **while the session is still alive**:

- **Pass / warn / skipped** → session ends; shutdown **reuses that result** (no duplicate validate run). **Git push already ran at `agent_end`** for durability — see [sandbox-validation-architecture.md](sandbox-validation-architecture.md).
- **Strict-mode failure** → the failure report (failed step, output tail) is injected back into the conversation as a follow-up turn — same idea as TUI `/validate` — and the agent gets to fix it. The **full** workflow re-runs at the next completion.
- Budget: `ORCHESTRA_VALIDATION_MAX_ATTEMPTS` (default 3). Exhausted → `validation.exhausted` event, job fails, and the failure→task loop below escalates to a human with the last validation report.
- Never injected when the agent escalated to a human (`NEEDS_HUMAN`/HITL) — those follow the WaitingHuman path instead.
- Observability: `validation.retry` / `validation.exhausted` events carry attempt counts and the failed step.

### Failure → task feedback loop (implemented 2026-07-10)

When a task-linked job fails (worker error / non-zero exit) or its PR is closed without merge, the Processor creates **one follow-up task** (`FailureFollowUpService`):

- Child of the failed task; inherits project, role, priority
- Description carries the failure context: job id, error message, result summary, branch, PR URL, and the original task description
- **`wait-for-human` + `Ready`, `createdBy: system:failure-loop`** — it lands on the Task Board for triage and the scheduler never auto-runs it (mode gate in `SchedulerPolicy`); a human starts it with `orca task run`
- Dedup: no new follow-up while an open one (`Ready`/`Pending`/`Assigned`/…) exists for the same task; a finished follow-up allows another on a later failure
- Out of scope by design: sandbox **provisioning** failures (infra, not code — retry the task instead) and ad-hoc jobs with no task link

### Agent notes before exit

Agents on task-linked jobs must leave findings via **`orca task note`** (see [task-notes.md](task-notes.md)) before the sandbox exits — especially validation work with no PR. Notes land in `ResultSummary` and appear on the Task Board as **Agent notes**. Job handoff may backfill notes if the agent wrote a summary but forgot the CLI call (`onlyIfEmpty`).

| Task mode | Agent command | Task status after job completes |
|-----------|---------------|--------------------------------|
| `wait-for-human` | `orca task note --summary "..."` | `WaitingHuman` — human reads notes |
| `auto-continue` | `orca task complete --summary "..."` | `Completed` (via CLI) or job sync |

---

## PR lifecycle → task status (events pipeline)

PR status checks run through the **same `job-events` queue** as worker events. Lazy refresh and future webhooks are alternate **triggers**; Processor is the single handler. See [api-processor-boundary.md](api-processor-boundary.md) for the full API vs Processor contract (ADR-11).

| Event | Publisher | Task effect |
|-------|-----------|-------------|
| `git.branch-pushed` | Worker | none |
| `job.handoff` | Worker | none |
| `pr.created` | API / Processor (auto-PR) | `resultArtifacts` += prUrl; linked task → `InReview` |
| `pr.status-check` | Manual refresh (`POST /api/tasks/refresh-pr`, Task Board button), `POST /api/tasks/{id}/refresh-pr`, `pr.created` follow-up, future scheduler | Processor polls provider (throttled); emits outcome events |
| `pr.merged` | Outcome of status-check **or** future webhook | `Completed` — unlock dependents |
| `pr.closed` | Outcome of status-check **or** future webhook (not merged) | `Failed` |
| `pr.status-checked` | Processor (audit) | none — PR still open |

See [events-and-git.md](events-and-git.md) for provider status mapping and webhook plan.

### Configurable project policy (P2)

```typescript
interface ProjectTaskPolicy {
  onPrCreated: "noop" | "waiting-human" | "auto-complete";
  onPrMerged: "noop" | "auto-complete";
  requirePrToComplete: boolean;  // task.complete rejected without prUrl artifact
}
```

**Recommended defaults:**

| Task kind | `onPrCreated` | `requirePrToComplete` |
|-----------|---------------|------------------------|
| Engineer / implementation | `noop` | `false` |
| Integrator / merge | `waiting-human` | `true` |
| Reviewer | `noop` | `false` (review comment is artifact) |

**Human override:** Task Board always allows manual **Complete** / **Fail** regardless of PR state.

### PR from job vs task

Today PRs attach to **jobs** (`Job.PrUrl`, `POST /api/jobs/{id}/pr`). For task-linked jobs:

1. PR is created from the **job** that executed the task (`AssignedJobId`).
2. Processor copies `Job.PrUrl` → task `resultArtifacts` when `pr.created` fires and `Job.TaskId` is set.
3. Task Board shows PR link on task detail (alongside “Created by job …”).

Do **not** require task `Completed` before PR — agents often push then open PR while still running; PR may also be human-only after job ends.

---

## Dependency unlock (multiple upstream tasks)

When **several tasks** must finish before a downstream task runs:

- Each upstream task completes independently (own jobs, own PRs optional).
- Downstream moves to `Ready` when `dependencyRule` satisfied (`all` | `any`).
- **No** “force close siblings when one opens PR.”
- Integrator task becomes `Ready` only when **all** deps `Completed` (merged in trunk, not merely `InReview`).

Edge case — **partial failure:**

| `dependencyRule` | One dep `Failed` | Downstream |
|------------------|------------------|------------|
| `all` | blocked | stays `Pending` until fail resolved or dep cancelled |
| `any` | others `Completed` | may become `Ready` (human should set this rarely) |

---

## Human gates (summary)

```
                    ┌─────────────────┐
                    │  Task: Ready    │
                    └────────┬────────┘
                             │ scheduler / Run
                             ▼
                    ┌─────────────────┐
                    │ Task: Assigned  │◄──── Job WaitingHuman (HITL in job UI)
                    │ Job: Running    │
                    └────────┬────────┘
                             │ worker.completed
              ┌──────────────┴──────────────┐
              ▼                             ▼
     no PR gate                   no PR gate
     Task: Completed              Task: WaitingHuman
              │                             │
     has commits + linked job              │
              ▼                             ▼
     Task: InReview                 (same if commits)
              │ pr.merged (events pipeline)
              ▼
     Task: Completed → unlock deps
              │
              └─ human override: Complete / Fail anytime on Task Board
```

---

## Implementation phases

| Phase | Deliverable |
|-------|-------------|
| **P0** (now) | `CreatedBy` job links in UI; `Job.TaskId` column exists; docs (this file) |
| **P1** | `POST /api/tasks/{id}/run`; set `Job.TaskId` on provision; `GET /api/tasks/{id}/jobs`; Processor `OnJobTerminal` updates task | ✅ Implemented |
| **P2** | Event-driven scheduler + caps (ADR-15); `POST /api/tasks/{id}/approve`; duplicate-run guard | ✅ Implemented |
| **P3** | PR merge gate + `InReview` status; manual `pr.status-check` refresh; dependency unlock on merge | ✅ Implemented |
| **P4** | Webhook `POST /webhooks/{provider}` → `pr.merged`/`pr.closed`; scheduled stale checks; project policy UI |
| **P5** | Branch `orchestra/{taskId}/…`; evaluation queue for `propose` tasks |

### Code touchpoints (P1)

| Component | Change |
|-----------|--------|
| `Program.cs` | `POST /api/tasks/{id}/run`, enrich task DTO with `assignedJob` like `sourceJob` |
| `AcaSandboxService` / job create path | Accept `taskId`, build prompt from task |
| `Orchestra.Processor` | On `worker.completed` / `job.failed`, update linked task |
| `JobLifecycle` / new `TaskLifecycle` | Pure functions + tests |
| `TaskBoard.tsx` | **Run** button on Ready tasks; job history list; PR link when present |
| `orca` CLI | `orca task run <id>`, `orca task jobs <id>` |

---

## Decisions (ADR summary)

### ADR-TJ-01: One active job per task

**Decision:** At most one non-terminal job per task at a time. Retries and re-runs are sequential.

**Alternatives rejected:** Multiple parallel jobs on one task (branch/worktree explosion, unclear ownership).

### ADR-TJ-02: PR merge completes task-linked work (revised)

**Decision:** For task-linked jobs with pushed commits, `pr.created` → task `InReview`; `pr.merged` (from status-check or webhook) → task `Completed`. `pr.created` alone does **not** complete the task.

**Alternatives rejected:** Auto-close on PR open (closes before review/CI); auto-close on push (too early); job-terminal `Completed` when PR still open (unlocks integrator too early).

### ADR-TJ-03: Job terminal drives task terminal (when linked)

**Decision:** When `Job.TaskId` is set, Processor maps job terminal status → task status per mode table above.

**Alternatives rejected:** Task stays `Assigned` forever after job ends (orphan state).

### ADR-TJ-04: Agents spawn tasks, not jobs

**Decision:** Fan-out is `orca task create`; scheduler is the only automatic job provisioner (plus human Run).

**Alternatives rejected:** Agent calls `POST /api/jobs` for each subtask (bypasses caps, deps, board).

---

## Open questions

| # | Question | Lean |
|---|----------|------|
| TJQ-01 | Auto-create `wait-for-human` task when linked job hits `WaitingHuman`? | Yes for task-linked; no for ad-hoc jobs ([limits-and-concurrency.md](limits-and-concurrency.md)) |
| TJQ-02 | On job retry, reuse same branch or new `orchestra/{jobId}`? | New job → new branch (current model); taskId-scoped branches in P3 |
| TJQ-03 | Should `task.complete` require `orca task complete` from the executing agent? | **Decided:** [task-notes.md](task-notes.md) — `orca task note` for `wait-for-human`; `orca task complete` for `auto-continue` |
| TJQ-04 | Cancel task → cancel active job? | Yes, cascade cancel sandbox |
| TJQ-05 | `AssignedJobId` vs query `Jobs WHERE TaskId`? | Keep both: `AssignedJobId` = current; history via query |
