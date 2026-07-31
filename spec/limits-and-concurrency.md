# Limits, Concurrency & Human Steering

> **Status: spec draft (policy + working pattern).**  
> This doc defines the operational model for bulk autonomous runs: how many jobs/tasks may run, how agents can fan out work, and where humans must gate (especially for **features**).

---

## Why this doc exists

Orchestra needs explicit policy so humans steer at the right gates while agents work continuously — without unbounded sandboxes, runaway task spawn, or agents starting work humans never approved.

A few thousand agents are easy to kick off via `orca` CLI and the jobs/tasks API. Without limits, that becomes a few thousand sandboxes. This is an **operational spec**: it intentionally biases toward safety and human control under high concurrency.

**Design principle:** Humans steer the ship. Agents work, work, work. Role choreography (PO → Architect → Engineer → Reviewer) is automated from patterns — not ad-hoc chat.

---

## Jobs vs Tasks — two layers of work

Orchestra has **two complementary execution models**:

| Layer | What it is | Best for |
|-------|------------|----------|
| **Job** | One agent-harness session in a sandbox (branch, live feed, follow-ups) | Same-session work, HITL dialogs, quick dogfood prompts |
| **Task** | Durable row in the work graph (`AgentTask`) with deps, mode, status | Planned work, parallel fan-out, human approval queues, scheduler-driven runs |

**Jobs are ephemeral sessions.** **Tasks are durable intent.**

### When the agent needs human input

Three signals set **`JobStatus.WaitingHuman`** (implemented):

1. **Harness HITL** — `extension_ui_request` for confirm/select/input/editor
2. **Explicit token** — agent ends with `[[[ORCHESTRA:NEEDS_HUMAN]]]` (optional `:reason` suffix)
3. **Default** — turn ends without a block → **`Paused`** (optional follow-up, shorter idle timeout)

| Situation | Job status | Human action | Sandbox |
|-----------|------------|--------------|---------|
| Agent blocked (HITL or token) | `WaitingHuman` | Reply in job UI or respond to HITL dialog | Stays alive (24h idle default) |
| Turn done, no block (interactive) | `Paused` | Optional follow-up | Stays alive (5m idle default) |
| Turn done, no block (autonomous) | `Paused` → `Completed` | Review branch / open PR | 5s grace, then worker exits |
| Worker exits | `Completed` | Review branch / open PR | Torn down |

### Interactive vs task continuation

**Same session (Jobs UI)** — keep the job open, send follow-up or HITL response. Context stays in the agent session.

**Async continuation (Task graph)** — with the scheduler live (ADR-15), agent should:

```bash
orca task create --title "Follow-up: <reason>" \
  --description "<human input needed + context>" \
  --mode wait-for-human \
  --depends-on <parent-task-id>
orca task complete --summary "Blocked pending human decision on ..."
```

Human approves/edits the task description → `orca task approve` → the scheduler provisions a **new job**. This frees the sandbox and fits bulk orchestration.

**Rule of thumb:** use **WaitingHuman jobs** for quick interactive blocks; use **`wait-for-human` tasks** for durable queue items the team triages on the Task Board.

---

## Work hierarchy — Features, Tasks, Subtasks

```
Feature          ← human starts (never agents)
  └─ Task        ← auto-runs when feature is active (unless gated)
       └─ Subtask ← agent may create; inherits parent feature context
```

### Feature

A **feature** is a human-scoped unit of intent: “Add limits spec”, “Implement task scheduler”.

| Property | Value |
|----------|-------|
| `taskType` | `feature` |
| Who starts | **Human only** |
| Who creates | Human or agent (agent proposals land in `proposed` status) |
| Default child mode | `auto-continue` under active feature |
| On human kick-off | All ready child tasks may run immediately (subject to concurrency caps) |

**Agents may never start a feature.** They may:

- Propose a feature (`taskType: feature`, `status: proposed`)
- Add tasks/subtasks under an existing or proposed feature
- Decompose work, set dependencies, assign roles

They may **not** transition a feature from `proposed` → `active` or enqueue sandbox jobs for a feature root.

### Task

Executable agent work at the feature level. Created by humans (at kick-off) or by agents (PO/Architect decomposition).

| Property | Value |
|----------|-------|
| `taskType` | `task` |
| `parentId` | feature id (or null for orphan tasks — discouraged) |
| Default mode under active feature | `auto-continue` |
| Role | PO, Architect, Engineer, Reviewer, Integrator (see [roles.md](roles.md)) |

### Subtask

Same as task with `parentId` set. Created by agents during execution (e.g. Engineer splits “Build API” into endpoint subtasks).

---

## Task modes

| Mode | Behavior | Who sets it |
|------|----------|-------------|
| `auto-continue` | Scheduler runs when deps met; no human gate before start | Default for tasks under active features |
| `wait-for-human` | Task completes → human must approve before dependents become `ready` | Human, or agent for explicit blocks |
| `propose` | Created but **not** scheduled until human approves | Agent-created features, major follow-ups |

Inheritance: task `mode` → project `defaultMode` → global default (`auto-continue` for tasks, `propose` for features).

### Auto-run vs wait-for-human — defaults

| Work unit | On human kick-off | Agent may start? |
|-----------|-------------------|------------------|
| **Feature** | Human activates → children become eligible | **Never** |
| **Task** (under active feature) | Auto-runs when `ready` + under caps | No (scheduler starts) |
| **Subtask** (agent-spawned) | Auto-runs if minor + within spawn budget | Agent creates; scheduler starts |
| **Major follow-up** | `propose` → evaluation queue | Agent creates only |
| **Feature proposal** | `propose` → human triage | Agent creates only |

When a human **kicks off a feature**, all non-blocked child tasks with `auto-continue` should run without per-task approval. Humans steer at feature boundaries and explicit `wait-for-human` gates — not every subtask.

---

## Follow-up tasks & mid-flight changes

Agents often need adjustments mid-implementation. Two tiers:

### Minor follow-up (auto within budget)

Scope: bugfix in same file, test fix, small refactor clearly implied by parent task.

| Rule | Value |
|------|-------|
| `changeClass` | `minor` |
| Mode | `auto-continue` |
| Requires | Parent feature `active`; within per-job spawn budget |
| Scheduler | Picks up immediately if under caps |

### Major follow-up (evaluation queue)

Scope: new API surface, dependency change, architecture pivot, scope expansion.

| Rule | Value |
|------|-------|
| `changeClass` | `major` |
| Mode | `propose` |
| Requires | Human approval on Task Board before `ready` |
| UX | “Pending review” queue per project/feature |

### Anti-loop follow-up budget

Prevent agents from spawning endless subtasks or re-planning loops.

| Limit | Default | Scope |
|-------|---------|-------|
| `maxSubtasksPerJob` | 8 | Subtasks created by one job/session |
| `maxFollowUpDepth` | 3 | Subtask → subtask → … chain depth |
| `maxMajorFollowUpsPerFeature` | 5 | Major proposals per feature before hard block |
| `followUpCooldownMinutes` | 15 | Min gap between major proposals from same parent |

When budget exceeded:

1. Agent must `complete` or `fail` current task with summary
2. Emit `task.spawn-limit-reached`
3. Optional: auto-create one `wait-for-human` task: “Review spawn limit — approve more work?”

---

## Concurrency caps

Caps apply at provision time (before sandbox create). Scheduler **must not** provision when a cap is hit — tasks stay `ready` and are ordered by priority + FIFO within tier.

| Cap | Default | Status | Notes |
|-----|---------|--------|-------|
| `globalMaxConcurrentJobs` | 20 | ✅ implemented | Hard ceiling across all projects (`Scheduler:GlobalMaxConcurrentJobs`) |
| `projectMaxConcurrentJobs` | 5 | ✅ implemented | Per repo/project (`Scheduler:ProjectMaxConcurrentJobs`) |
| `featureMaxConcurrentJobs` | 3 | planned (P3) | Parallel sandboxes per active feature |
| `userMaxConcurrentJobs` | 2 | planned (P4) | Per human who kicked off work (abuse guard) |
| `tenantMaxConcurrentJobs` | per tenant | planned (ADR-16) | Prerequisite for shared hosting — on a multi-tenant deployment, `globalMaxConcurrentJobs` is exactly what one tenant can consume. See [openspecs/access-control.md](openspecs/access-control.md#shared-host-capacity) |
| `tenantMaxTokensPerMinute` | per tenant | planned (ADR-16) | Shared Foundry TPM quota binds before sandbox quota does, and a monthly spend cap is the wrong timescale for it |

> **Admission control (ADR-16).** Runtime caps alone do not make a shared pool safe: a tenant *under* its own cap can still exhaust subscription quota and fail another tenant's provision. Tenant onboarding therefore checks the sum of provisioned caps against subscription and Foundry quota under a configured oversubscription ratio — a pricing input as much as an ops setting. Details in [openspecs/access-control.md](openspecs/access-control.md#shared-host-capacity).

### Scheduler behavior when limits hit (implemented, ADR-15)

The scheduler is event-driven (no polling — see [tasks.md](tasks.md)). `SchedulerPolicy.Decide` runs per `task.schedule` message in the Processor:

- **Skip** (drop the request): task not `ready`, mode gate fails (`wait-for-human` without explicit approval), unscoped project, an active job already exists, or scheduler disabled (`Scheduler:Enabled=false`)
- **Defer**: global or project cap hit → the message is re-enqueued with a Service Bus scheduled delay (`Scheduler:RetryDelaySeconds`, default 60) and the task stays `ready`
- **Schedule**: create job, mark task `assigned`, provision sandbox

Deferred tasks are logged with reason (`global-cap` / `project-cap`); a dedicated `task.queued` observability event is still planned.

### CLI / API abuse guard

| Limit | Default |
|-------|---------|
| `maxJobsPerUserPerHour` | 50 |
| `maxTasksCreatedPerJob` | 20 |
| `maxPendingProposalsPerProject` | 100 |

Returns `429` with `Retry-After` when exceeded.

---

## Spawn & fan-out limits

| Limit | Default | Enforcement |
|-------|---------|-------------|
| `maxGraphDepth` | 6 | Reject `create_task` if depth > limit |
| `maxSubtasksPerFeaturePerHour` | 30 | Rate limit per feature |
| `maxParallelReadyPerFeature` | 10 | Ready queue depth before PO must consolidate |

Agent `create_task` API returns `403` with clear message when a limit blocks creation.

---

## Scheduler gating — preconditions before sandbox

All must pass before `AcaSandboxService.ProvisionAsync`:

1. Task status is `ready` (not `propose`, not `pending`)
2. `taskType` is `task` or `subtask` — **not** `feature`
3. All dependencies satisfied per `dependencyRule`
4. Concurrency caps not exceeded
5. Spawn budgets not exceeded for parent chain
6. Project has valid repo credentials
7. No duplicate active job for same task (see [task-job-lifecycle.md](task-job-lifecycle.md))

---

## Git workflow (jobs)

Agents **must not** run `git commit` or `git push`. The worker auto-commits uncommitted changes and pushes `orchestra/<jobId>` on `agent_end` and worker exit.

Sandbox layout: repo at `/sandbox/repo`, platform scratch at `/sandbox/.orchestra` (see [events-and-git.md](events-and-git.md)).

| Step | Owner |
|------|-------|
| Clone + branch `orchestra/<jobId>` | `entrypoint.sh` → `/sandbox/repo` |
| Edit files | Agent (`@orchestra/agent` tools, cwd = repo) |
| Optional PR draft | Agent → `.orchestra/pr.md` (not committed) |
| Commit + push | `worker.mjs` (`pushBranchIfChanged`) |
| Handoff → DB | `job.handoff` / `worker.completed` → Processor |
| Create PR | Human clicks UI → `POST /api/jobs/{id}/pr` (GitHub/ADO API) |

---

## API / CLI surface

### Task fields (additions)

```typescript
interface AgentTask {
  taskType: "feature" | "task" | "subtask";
  changeClass?: "minor" | "major";       // follow-up tier
  status: /* existing */ | "proposed";   // proposed = awaiting human
  featureId?: string;                    // denormalized for cap queries
}
```

### Commands

```bash
# Human-only: activate a feature (starts eligible children)
orca feature start <feature-id>

# Agent: propose feature (cannot start)
orca task create --type feature --mode propose --title "..."

# Agent: add work under active feature
orca task create --parent <feature-id> --mode auto-continue --title "..."

# Agent: major course correction
orca task create --parent <task-id> --change-class major --mode propose --title "..."

# Triage queue
orca task list --status proposed --project <id>
orca task approve <task-id>    # proposed → pending/ready
orca task reject <task-id> --reason "..."
```

### Events

| Event | When |
|-------|------|
| `feature.proposed` | Agent creates feature proposal |
| `feature.started` | Human activates feature |
| `task.queued` | Ready but blocked by cap |
| `task.spawn-limit-reached` | Follow-up budget exhausted |
| `task.pending-review` | Major follow-up awaiting human |

---

## Human-input detection (implemented on Jobs)

**Autonomous mode** tells agents not to ask prose questions; when truly blocked they must emit:

```
[[[ORCHESTRA:NEEDS_HUMAN]]]
```

or rely on harness HITL. The worker classifies at `agent_end` and the processor sets `WaitingHuman` vs `Paused`.

Env vars:

| Var | Default | Purpose |
|-----|---------|---------|
| `ORCHESTRA_AUTONOMOUS` | `true` | Prepend autonomous directive to prompt |
| `ORCHESTRA_VALIDATION_MAX_ATTEMPTS` | `3` | In-session fix turns when pre-push validation blocks, before the job fails ([task-job-lifecycle.md](task-job-lifecycle.md)) |
| `JOB_IDLE_TIMEOUT_MS` | `300000` (5m) | Idle timeout when status would be `Paused` |
| `JOB_WAITING_HUMAN_TIMEOUT_MS` | `86400000` (24h) | Idle timeout when `WaitingHuman` |

---

## Seeds inspiration ([jayminwest/seeds](https://github.com/jayminwest/seeds))

[Seeds](https://github.com/jayminwest/seeds) is a git-native issue tracker for agent workflows (JSONL in `.seeds/`, Bun CLI). Useful patterns for Orchestra:

| Seeds concept | Orchestra mapping |
|---------------|-------------------|
| **Issue / seed** | `AgentTask` (executable unit) |
| **`sd ready`** — open, unblocked | Task scheduler picks `Ready` tasks with satisfied deps |
| **`sd dep add` / `blockedBy`** | `DependencyIds` + `DependencyRule` on tasks |
| **`sd plan submit`** — decompose into child seeds with step deps | **Feature** (human-started) → child tasks with graph |
| **`sd plan outcome`** | Task `complete` / `fail` + result summary |
| **`sd prime`** — agent context | Sandbox env: `ORCA_TASK_ID`, task description in prompt |
| **Git-native storage** | Orchestra uses SQL + git branches per job (`orchestra/{jobId}`) |

Seeds keeps planning and execution in-repo; Orchestra centralizes orchestration (scheduler, sandboxes, UI) but adopts the same **ready queue + dependency graph + human-gated plans** mental model.

---

## Implementation phases

| Phase | Scope |
|-------|-------|
| **P0** ✅ | Job auto-push; autonomous directive; docs |
| **P1** | `taskType`, `propose` status, `orca feature start` |
| **P2** ✅ (2026-07-10) | Event-driven scheduler with global + project caps (ADR-15) |
| **P3** | Feature-level caps, spawn budgets, pending-review UI |
| **P4** | Per-user rate limits, analytics on `task.queued` |

---

## Related docs

- [tasks.md](tasks.md) — task graph and scheduler
- [roles.md](roles.md) — role defaults
- [cli.md](cli.md) — `orca` commands
- [archive/worker-sdk.md](archive/worker-sdk.md) — original HITL + follow-up design (historical)
- [events-and-git.md](events-and-git.md) — branch naming, PR flow

## Open questions

- Should `NEEDS_HUMAN` on a job auto-create a `wait-for-human` task? (Leaning: yes for task-linked jobs, no for ad-hoc jobs.) → [task-job-lifecycle.md](task-job-lifecycle.md) TJQ-01
- Default cap values after dogfood — tune from metrics.
- Evaluation queue UX: separate board column vs filter on Task Board.
