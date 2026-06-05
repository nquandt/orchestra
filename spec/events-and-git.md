# Event-Driven Architecture & Git Strategy

## Event-Driven Architecture (EDA)

Orchestra is fundamentally event-driven. Every state change — task created, agent started, PR opened, review completed — is an event on the bus. This enables:

1. **Internal reactions** — scheduler picks up ready tasks, integrator triggers on parallel completion
2. **External webhooks** — ADO fires events on PR create/update/merge; Orchestra consumes them
3. **Auto-triggers** — "when an agent opens a PR, auto-assign a reviewer agent"
4. **Extensibility** — new behaviors added by subscribing to events, not modifying core logic

---

## Event Bus (Azure Service Bus)

All events flow through Service Bus. Consumers subscribe to topics by event type.

### Internal Events (Orchestra → Orchestra)

```typescript
type OrchestraEvent =
  // Task lifecycle
  | { type: "task.created"; taskId: string; roleId: string; createdBy: string }
  | { type: "task.ready"; taskId: string }
  | { type: "task.assigned"; taskId: string; jobId: string; sandboxId: string }
  | { type: "task.progress"; taskId: string; message: string }
  | { type: "task.waiting-human"; taskId: string; prompt: string }
  | { type: "task.completed"; taskId: string; result: TaskResult }
  | { type: "task.failed"; taskId: string; error: string }
  | { type: "task.rejected"; taskId: string; feedback: TaskRejection }
  | { type: "task.approved"; taskId: string; approval: TaskApproval }
  | { type: "task.cancelled"; taskId: string }

  // Git / PR lifecycle
  | { type: "git.branch-created"; taskId: string; branch: string; repo: string }
  | { type: "git.branch-pushed"; taskId: string; branch: string; commitSha: string }
  | { type: "pr.created"; taskId: string; prId: number; repo: string; sourceBranch: string; targetBranch: string }
  | { type: "pr.updated"; prId: number; commitSha: string }
  | { type: "pr.review-requested"; prId: number; reviewerRole: string }
  | { type: "pr.approved"; prId: number; approvedBy: string }
  | { type: "pr.rejected"; prId: number; rejectedBy: string; feedback: string }
  | { type: "pr.merged"; prId: number; targetBranch: string }
  | { type: "pr.conflict"; prId: number; conflictingFiles: string[] }

  // Sandbox lifecycle
  | { type: "sandbox.provisioning"; jobId: string }
  | { type: "sandbox.ready"; jobId: string; sandboxId: string }
  | { type: "sandbox.snapshot-created"; jobId: string; snapshotName: string }
  | { type: "sandbox.resumed"; jobId: string; sandboxId: string }
  | { type: "sandbox.deleted"; jobId: string }

  // Agent session
  | { type: "agent.started"; jobId: string; taskId: string; model: string }
  | { type: "agent.tool-call"; jobId: string; tool: string; args: Record<string, any> }
  | { type: "agent.turn-completed"; jobId: string; turnNumber: number }
  | { type: "agent.hitl-requested"; jobId: string; requestType: string; message: string }
  | { type: "agent.completed"; jobId: string; summary: string }
  | { type: "agent.errored"; jobId: string; error: string };
```

### External Events (ADO → Orchestra) — V2

ADO can fire webhooks on dozens of events. The ones we care about:

| ADO Event | Orchestra Reaction |
|-----------|-------------------|
| `git.push` | Could trigger a task ("new commits on main — run tests") |
| `git.pullrequest.created` | If created by a human, could auto-assign a reviewer agent |
| `git.pullrequest.updated` | Re-run review agent on new commits |
| `git.pullrequest.merged` | Mark associated task as fully done; clean up branches |
| `git.pullrequest.comment` | Surface in Orchestra UI; optionally trigger agent response |
| `build.complete` | If CI fails, auto-create a "fix build" task |
| `workitem.created` | Import ADO work items as Orchestra tasks (bidirectional sync) |

**Implementation:** A webhook endpoint in the Orchestrator API:

```
POST /webhooks/ado
  ← ADO sends event payload
  → Orchestra validates, maps to internal event, publishes to Service Bus
```

**V2 scope.** MVP uses Orchestra as the source of truth. ADO webhooks are additive automation once the core loop is solid.

---

## Reaction Rules (Event → Action)

The power of EDA: declarative rules that trigger actions on events.

```typescript
interface ReactionRule {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  projectId?: string;                    // scoped to project, or global

  trigger: {
    eventType: string;                   // e.g. "pr.created"
    filter?: Record<string, any>;        // e.g. { "createdBy": "agent:*" }
  };

  action: ReactionAction;
}

type ReactionAction =
  | { type: "create_task"; roleId: string; title: string; description: string; mode: string }
  | { type: "assign_reviewer"; roleId: string }
  | { type: "notify_human"; channel: "ui" | "email" | "teams"; message: string }
  | { type: "cancel_task"; taskId: string }
  | { type: "run_command"; command: string }  // e.g., trigger a pipeline
  ;
```

### Example rules

| Rule | Trigger | Action |
|------|---------|--------|
| Auto-review agent PRs | `pr.created` where `createdBy = agent:*` | `create_task(role: reviewer, description: "Review PR #{{prId}}")` |
| Notify on HITL | `agent.hitl-requested` | `notify_human(channel: ui, message: "Agent needs input on task {{taskId}}")` |
| Auto-fix broken build | `build.complete` where `status = failed` | `create_task(role: engineer, title: "Fix build failure", mode: wait-for-human)` |
| Cleanup on merge | `pr.merged` | `cancel_task` for any open sub-tasks on that branch |
| Re-review on push | `pr.updated` where reviewer previously rejected | `create_task(role: reviewer, description: "Re-review after changes")` |

**MVP:** Rules are hard-coded in the scheduler (the auto-review-on-PR-create rule specifically). V2 makes them user-configurable via UI.

---

## Event Flow Diagram

```
                     ADO Webhooks (V2)
                          │
                          ▼
┌──────────────────────────────────────────────────────────┐
│                   Azure Service Bus                       │
│                                                          │
│  Topics:                                                 │
│   ├─ orchestra.tasks       (task lifecycle events)       │
│   ├─ orchestra.git         (branch/PR events)            │
│   ├─ orchestra.sandbox     (sandbox lifecycle)           │
│   ├─ orchestra.agent       (pi RPC events, bridged)      │
│   └─ orchestra.external    (ADO webhooks, V2)            │
│                                                          │
│  Subscriptions:                                          │
│   ├─ scheduler-sub         → Scheduler service           │
│   ├─ reaction-sub          → Reaction engine             │
│   ├─ frontend-sub          → SSE push to browser         │
│   ├─ metrics-sub           → Metrics/analytics store     │
│   └─ audit-sub             → Audit log (append-only)     │
└──────────────────────────────────────────────────────────┘
         │           │           │           │
         ▼           ▼           ▼           ▼
    Scheduler    Reactions    Frontend    Metrics
   (provision,   (auto-      (live UI     (dashboard
    assign,       review,     updates)     charts)
    advance       notify,
    graph)        cleanup)
```

---

# Git Strategy

## Principle: Trunk-Based Development

Every repo has a trunk (`main` or `master` — detected per repo). All code reaches trunk via pull request. No direct pushes.

---

## Branch Naming

```
orchestra/<taskId>/<slug>
```

Examples:
```
orchestra/t-0042/add-settings-api
orchestra/t-0043/add-settings-ui
orchestra/t-0044/integrate-settings
```

- Prefix `orchestra/` makes agent branches instantly identifiable
- `<taskId>` links the branch to the task for traceability
- `<slug>` is a short human-readable label derived from the task title

---

## Branch Lifecycle per Task

```
1. Task assigned to Engineer agent
   └─ Scheduler creates branch: orchestra/<taskId>/<slug> from trunk

2. Agent works in its sandbox, all commits go to that branch
   └─ Agent pushes periodically (or on task completion)

3. Task completed
   └─ Agent creates a PR: orchestra/<taskId>/<slug> → trunk
   └─ Event: pr.created → triggers auto-review (if rule enabled)

4. Review
   └─ Reviewer agent (or human) reviews the PR
   └─ Approve → PR is merge-ready
   └─ Reject → feedback event → task re-runs with feedback context

5. Merge
   └─ Human approves merge (MVP) or Integrator agent merges (V2)
   └─ Branch deleted after merge
```

---

## Parallel Work: Branch per Task, Merge via Integrator

When the PO decomposes into parallel tasks (e.g., "Build API" + "Build UI"):

```
trunk (main)
  ├── orchestra/t-0042/build-api        ← Engineer A
  └── orchestra/t-0043/build-ui         ← Engineer B
                                         (parallel, independent)

Both complete → Integrator task (t-0044) becomes ready:

  Option A: Sequential merge
    PR: t-0042 → main  (merge)
    PR: t-0043 → main  (merge, resolve conflicts if any)

  Option B: Integration branch (if conflicts expected)
    Create: orchestra/t-0044/integrate
    Merge t-0042 into integrate
    Merge t-0043 into integrate (resolve conflicts)
    PR: integrate → main
```

**Decision:** Option A (sequential) by default. If the Integrator detects merge conflicts, it falls back to Option B (integration branch). The Integrator agent has `modify_code` permission specifically for conflict resolution.

---

## Trunk Detection

The Orchestrator detects the default branch per repo via ADO API:

```
GET https://dev.azure.com/{org}/{project}/_apis/git/repositories/{repo}
  → response.defaultBranch = "refs/heads/main" (or "refs/heads/master")
```

Stored on the `Project` entity. All PRs target this branch.

---

## PR Creation

Agents create PRs via the ADO REST API (called through the task tool extension in the sandbox, or by the Orchestrator on behalf of the agent).

```typescript
// PR created by agent
{
  title: "[Orchestra] t-0042: Add settings API",
  description: `
    ## Task
    ${task.title}

    ## Changes
    ${task.result.summary}

    ## Agent Session
    [View full session](https://orchestra.example.com/jobs/${task.assignedJobId})

    ---
    *This PR was created by Orchestra (role: ${task.roleId})*
  `,
  sourceRefName: "refs/heads/orchestra/t-0042/add-settings-api",
  targetRefName: "refs/heads/main",
  labels: [
    { name: "orchestra" },
    { name: `role:${task.roleId}` },
    { name: `task:${task.id}` }
  ]
}
```

---

## Agent Identity in Git

Agents commit as a shared service identity:

```
Author: Orchestra Agent <orchestra-agent@yourorg.com>
```

The commit message includes the task ID for traceability:

```
[orchestra:t-0042] Add settings API endpoint

Implements GET/PUT /api/settings for user profile and notification preferences.
Includes EF Core migration and unit tests.
```

---

## Open Questions

| # | Question |
|---|---------|
| GQ-01 | Should agents push on every commit or batch-push on task completion? (Frequent pushes = better visibility; batch = less noise) |
| GQ-02 | Who merges? MVP = human only. V2 = Integrator agent can merge if all checks pass and a human has approved. Configurable? |
| GQ-03 | Should Orchestra create ADO work items alongside tasks for bidirectional visibility? Or is Orchestra the sole source of truth? |
| GQ-04 | How do we handle repos with branch policies (required reviewers, build validation)? The agent's PR must pass these gates. |
| GQ-05 | Should reaction rules be hard-coded for MVP or immediately user-configurable? |
