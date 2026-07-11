# Task System — Self-Orchestrating Work Queue

## Vision

Orchestra doesn't just run one-shot tasks — it manages a **work graph**. An agent can decompose a task into subtasks and push them back onto the queue. Those subtasks can run in parallel or serially, with dependency constraints, and when a set completes, a follow-up task can analyze the aggregate results.

The system should eventually **build itself.** A developer says "create feature X" and the first agent:
1. Analyzes the requirement
2. Decomposes it into N subtasks (with dependency edges)
3. Pushes each subtask to the task queue
4. Worker agents pick them up (parallel where possible)
5. When dependencies are met, downstream tasks auto-trigger
6. A final "review" task synthesizes results

This is the **dogfooding loop** — Orchestra is the first project managed by Orchestra.

---

## Concepts

### Task

The fundamental unit of work.

```typescript
interface Task {
  id: string;
  projectId: string;                    // which repo / project this belongs to
  parentId?: string;                     // the task that spawned this one (null = root)
  title: string;
  description: string;                   // natural language prompt for the agent
  status: TaskStatus;
  priority: number;                      // lower = higher priority
  
  // Execution
  assignedJobId?: string;                // the sandbox job executing this task
  result?: TaskResult;                   // output when completed
  
  // Orchestration
  mode: "auto-continue" | "wait-for-human";  // per-task override
  dependencies: string[];                // task IDs that must complete before this starts
  dependencyRule: "all" | "any";         // all deps done vs any dep done
  
  // Lifecycle
  createdAt: Date;
  createdBy: string;                     // userId or "agent:<jobId>"
  startedAt?: Date;
  completedAt?: Date;
  
  // Metadata
  labels: Record<string, string>;        // arbitrary k/v for filtering
  estimatedComplexity?: "trivial" | "small" | "medium" | "large";
}

type TaskStatus = 
  | "pending"          // waiting for dependencies or queue position
  | "ready"            // dependencies met, eligible for pickup
  | "assigned"         // agent is working on it
  | "waiting-human"    // agent paused, needs human input
  | "in-review"        // agent done, PR open — waiting for merge in provider
  | "completed"        // done successfully
  | "failed"           // agent failed or errored
  | "cancelled";

interface TaskResult {
  summary: string;                       // agent-written summary of what was done (see task-notes.md)
  artifacts: string[];                   // file paths, PR URLs, etc.
  childTaskIds: string[];                // tasks spawned during execution
  sessionId: string;                     // agent session for full replay
}
```

### Project

Groups tasks under a repo + configuration.

Every task has a `projectId`. Tasks created without an explicit project are assigned the **root project** (`000000000000`, name `"Unscoped"`). The root project has no repo — assign a real project (or run from a job with `ORCA_PROJECT_ID`) before `orca task run`.

```typescript
interface Project {
  id: string;
  name: string;
  repoUrl: string;                       // ADO repo URL
  branch: string;
  defaultMode: "auto-continue" | "wait-for-human";  // project-level default
  defaultModel: string;                  // Foundry deployment name
  egressAllowList?: string[];            // additional hosts beyond defaults
  labels: Record<string, string>;
}
```

### Task Graph

Tasks form a **DAG** (directed acyclic graph) via `dependencies`. The scheduler walks the graph:

```
  ┌──────────────┐
  │ Analyze Req  │  (root task, submitted by human)
  └──────┬───────┘
         │ spawns
    ┌────┴────┐
    ▼         ▼
┌────────┐ ┌────────┐
│ Build  │ │ Build  │  (parallel, no deps on each other)
│ API    │ │ UI     │
└───┬────┘ └───┬────┘
    │          │
    └────┬─────┘
         ▼
   ┌───────────┐
   │ Integrate │  (depends on both API + UI)
   │ + Test    │
   └─────┬─────┘
         ▼
   ┌───────────┐
   │  Review   │  (depends on Integrate)
   └───────────┘
```

---

## Execution Modes

### Per-task: `mode`

| Mode | Behavior |
|------|----------|
| `auto-continue` | Agent completes and system immediately schedules dependent tasks. No human gate. |
| `wait-for-human` | Agent completes and system notifies the human. Human reviews output and explicitly approves before dependents are scheduled. |

### Inheritance

1. Task-level `mode` wins if set
2. Else project-level `defaultMode` 
3. Else global setting (configurable in Orchestra settings)

### Mixed mode example

"Build API" and "Build UI" run `auto-continue`. "Review" is `wait-for-human`. The human only needs to check in once — after integration, before final merge.

---

## Agent Task API

Agents need to be able to **create tasks** during execution. This is what makes the system self-orchestrating.

The Orchestrator exposes a task API that the agent can call. In the worker sandbox this is available today via the **`orca` CLI** (pre-installed, configured with `ORCA_API_URL` + `ORCA_TOKEN` + `ORCA_TASK_ID` at sandbox start).

### Agent-facing tools

```
create_task(title, description, dependencies?, mode?, labels?)
  → creates a child task linked to the current task

list_tasks(projectId, status?, labels?)
  → query sibling/related tasks for context

update_task(taskId, status?, result?)
  → mark current task done with a result summary

get_task(taskId)
  → read a task's details and result
```

### Implementation options

| Option | Mechanism | Status |
|--------|-----------|--------|
| **A. `orca` CLI in sandbox** | Worker image ships `orca`; agent shells out (`orca task create/complete/note/...`) | ✅ current |
| **B. Native agent tool** | First-class tool in `@orchestra/agent` calling the API directly | possible later |
| **C. MCP server** | Orchestrator exposes an MCP endpoint the agent connects to | not planned |

(TQ-02 resolution deferred — Option A is the working implementation; revisit B once the scheduler has run under load.)

---

## Scheduler (implemented — event-driven, ADR-15)

The scheduler is **not a polling loop**. The Processor scales to zero on KEDA Service Bus rules, so the scheduler is a `task.schedule` message handler on the `job-events` queue — a schedulable task *wakes* the Processor.

**Publish points** (each sends `task.schedule { taskId, reason, approved, attempt }`):

| Trigger | Where | `approved` |
|---------|-------|------------|
| Task created directly `ready` with `auto-continue` | `POST /api/tasks` | no |
| Dependencies met after upstream completes / PR merges | `TaskLifecycle.UnlockDependentsAsync` | no |
| Human approves a `waiting-human` task | `POST /api/tasks/{id}/approve` | yes |
| Recovery sweep | `POST /api/tasks/schedule-sweep` / `orca task sweep` | no |

**Handler** (`TaskSchedulerService` + pure `SchedulerPolicy`, Processor):

1. Re-validate: task still `ready`, mode allows auto-run (`auto-continue`, or explicit approval), project scoped, no active job for the task
2. Check concurrency caps (global + per-project active-job counts, config section `Scheduler`, defaults 20/5 — see [limits-and-concurrency.md](limits-and-concurrency.md))
3. **At cap:** re-enqueue the same message with a Service Bus scheduled delay (default 60s) — event-driven retry, task stays `ready`
4. Under cap: create job from task, mark task `assigned`, provision the sandbox inline (`JobProvisioner`, shared with the API's run path)

Completion feedback (job terminal → task status → unlock dependents) already flows through the same queue's lifecycle events; dependents that become `ready` publish their own `task.schedule`, so graphs execute end-to-end without any component polling.

**Not auto-scheduled by design:** manual `PATCH` to `ready`, tasks reset to `ready` by job cancellation, `wait-for-human` tasks without approval, unscoped (root-project) tasks. Use `orca task run` for those.

**Lifecycle rules** (one active job per task, PR does not auto-close, job terminal → task status): [task-job-lifecycle.md](task-job-lifecycle.md).

---

## Observability & Tracking

### Dashboard views

| View | Shows |
|------|-------|
| **Task Board** | Kanban-style: Pending → Ready → Running → Done/Failed. Filter by project, labels. |
| **Task Graph** | Visual DAG of task dependencies. Color-coded by status. Click to drill into session. |
| **Timeline** | Gantt-style view of task execution over time. Shows parallelism. |
| **Activity Feed** | Chronological stream: task created, task assigned, agent output, HITL prompt, task completed. |
| **Agent Logs** | Deep link from any task to its agent session replay. Full tool call history. |

### Events (all go to Service Bus)

```typescript
type TaskEvent = 
  | { type: "task.created"; taskId: string; createdBy: string }
  | { type: "task.ready"; taskId: string }
  | { type: "task.assigned"; taskId: string; jobId: string }
  | { type: "task.progress"; taskId: string; message: string }
  | { type: "task.waiting-human"; taskId: string; prompt: string }
  | { type: "task.completed"; taskId: string; result: TaskResult }
  | { type: "task.failed"; taskId: string; error: string }
  | { type: "task.cancelled"; taskId: string }
  | { type: "task.child-created"; parentId: string; childId: string };
```

### Metrics

- Tasks created / completed / failed per hour
- Average task duration by complexity
- Agent utilization (sandbox hours)
- Dependency chain depth
- Human wait time (time between `waiting-human` and human response)

---

## Dogfooding: How Orchestra Builds Itself

### Bootstrap scenario

1. Human creates an Orchestra project pointing at the `orchestra` repo
2. Human submits root task: "Add task-scoped branch support to the worker"
3. Agent analyzes the codebase, creates child tasks:
   - "Implement branch naming in git-handoff"
   - "Write integration test for branch handoff"
   - "Update worker Dockerfile / entrypoint"
   - "Update events-and-git.md spec with final design"
4. All 4 run in parallel (no cross-dependencies), `auto-continue`
5. Agent creates a 5th task: "Review and integrate the changes" with `dependencies: [task1, task2, task3, task4]`, `mode: wait-for-human`
6. Human gets notified when 1-4 are done, reviews, approves
7. Review agent runs, creates a PR

### Self-improvement loop

Orchestra agents can create issues *about Orchestra itself*:
- "The task graph view doesn't show failed tasks clearly — file a task to add red coloring"
- "Snapshot resume took 45s — file a task to investigate cold-start optimization"

The task tool (`create_task`) is available in every agent session. With `mode: wait-for-human` as the project default, nothing auto-executes without a human check.

---

## Open Questions

| # | Question | Status |
|---|---------|--------|
| TQ-01 | Max task graph depth? | → See [limits-and-concurrency.md](limits-and-concurrency.md) (`MaxTaskDepth`, spawn limits) |
| TQ-02 | Agent task-tool surface: `orca` CLI vs native agent tool vs MCP? | `orca` CLI works today; revisit a native `@orchestra/agent` tool after scheduler runs under load |
| TQ-03 | How does branching work? If "Build API" spawns a subtask that modifies the same files as "Build UI," they'll conflict. Do we need per-task branches + merge? | → Partial: [events-and-git.md](events-and-git.md) integrator flow; task-scoped branches in [task-job-lifecycle.md](task-job-lifecycle.md) P3 |
| TQ-04 | Cost controls — max concurrent sandboxes, max task depth, max tokens per task? | → See [limits-and-concurrency.md](limits-and-concurrency.md) |
| TQ-05 | Should completed task results be injected as context into dependent tasks automatically? | Open |
| TQ-06 | Tasks triggering jobs — multiple runs, PR vs complete? | → **Decided (spec):** [task-job-lifecycle.md](task-job-lifecycle.md) |
