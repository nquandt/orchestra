# Limits, Concurrency & Human Steering

> **Status: draft outline + architectural direction.**  
> Policy details (exact limits, scheduler pseudocode) are still to be filled in by agent dogfood.

## Why this doc exists

Orchestra needs explicit policy so humans steer at the right gates while agents work continuously — without unbounded sandboxes, runaway task spawn, or agents starting work humans never approved.

---

## Jobs vs Tasks — two layers of work

Orchestra has **two complementary execution models**:

| Layer | What it is | Best for |
|-------|------------|----------|
| **Job** | One interactive pi session in a sandbox (branch, live feed, follow-ups) | Same-session work, HITL dialogs, quick dogfood prompts |
| **Task** | Durable row in the work graph (`AgentTask`) with deps, mode, status | Planned work, parallel fan-out, human approval queues, scheduler-driven runs |

**Jobs are ephemeral sessions.** **Tasks are durable intent.**

### When the agent needs human input

Three signals set **`JobStatus.WaitingHuman`** (implemented):

1. **Pi HITL** — `extension_ui_request` for confirm/select/input/editor
2. **Explicit token** — agent ends with `[[[ORCHESTRA:NEEDS_HUMAN]]]` (optional `:reason` suffix)
3. **Default** — turn ends without a block → **`Paused`** (optional follow-up, shorter idle timeout)

| Situation | Job status | Human action | Sandbox |
|-----------|------------|--------------|---------|
| Agent blocked (HITL or token) | `WaitingHuman` | Reply in job UI or respond to HITL dialog | Stays alive (24h idle default) |
| Turn done, no block | `Paused` | Optional follow-up | Stays alive (5m idle default) |
| Worker exits | `Completed` | Review branch / open PR | Torn down |

### Interactive vs task continuation

**Same session (Jobs UI)** — keep the job open, send follow-up or HITL response. Context stays in pi session.

**Async continuation (Task graph)** — when scheduler exists, agent should:

```bash
orca task create --title "Follow-up: <reason>" \
  --description "<human input needed + context>" \
  --mode wait-for-human \
  --depends-on <parent-task-id>
orca task complete --summary "Blocked pending human decision on ..."
```

Human approves/edits the task description → task becomes `Ready` → scheduler provisions a **new job**. This frees the sandbox and fits bulk orchestration.

**Rule of thumb:** use **WaitingHuman jobs** for quick interactive blocks; use **`wait-for-human` tasks** for durable queue items the team triages on the Task Board.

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

Seeds keeps planning and execution in-repo; Orchestra centralizes orchestration (scheduler, sandboxes, UI) but should adopt the same **ready queue + dependency graph + human-gated plans** mental model.

---

## Work hierarchy (target)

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
| Default child mode | `auto-continue` under active feature |

### Task / Subtask

Executable agent work. Subtasks = any task with `parentId`. Agents may create subtasks subject to spawn limits (TBD).

---

## Outline (policy still to be written)

1. **Who may start what** — Humans activate features; agents propose features and create tasks but never start features
2. **Auto-run vs wait-for-human** — Defaults by task type/role; what runs when a human kicks off a feature
3. **Follow-up tasks** — Minor (auto within budget) vs major (pending-review) vs feature-level (propose only)
4. **Concurrency caps** — Global, per-project, per-feature; scheduler behavior when limits hit
5. **Spawn limits** — Max subtasks per job, per feature per hour, max graph depth
6. **Scheduler gating** — Preconditions before provisioning a sandbox
7. **API / CLI surface** — Fields, commands, enforcement
8. **Events & observability** — `task.blocked`, `feature.started`, pending-review queue
9. **Implementation phases** — Scheduler, feature entity, limits enforcement

---

## Human-input detection (implemented on Jobs)

**Autonomous mode** tells agents not to ask prose questions; when truly blocked they must emit:

```
[[[ORCHESTRA:NEEDS_HUMAN]]]
```

or rely on pi HITL. The worker classifies at `agent_end` and the processor sets `WaitingHuman` vs `Paused`.

Env vars:

| Var | Default | Purpose |
|-----|---------|---------|
| `ORCHESTRA_AUTONOMOUS` | `true` | Prepend autonomous directive to prompt |
| `JOB_IDLE_TIMEOUT_MS` | `300000` (5m) | Idle timeout when status would be `Paused` |
| `JOB_WAITING_HUMAN_TIMEOUT_MS` | `86400000` (24h) | Idle timeout when `WaitingHuman` |

---

## Related docs

- [tasks.md](tasks.md) — task graph and scheduler
- [roles.md](roles.md) — role defaults
- [cli.md](cli.md) — `orca` commands
- [worker-sdk.md](worker-sdk.md) — HITL + follow-up flow

## Open questions

- Exact default limits (global / project / feature concurrency)
- Auto-create continuation task when `NEEDS_HUMAN` token detected (vs human-only)
- Evaluation queue UX for major follow-ups on Task Board
