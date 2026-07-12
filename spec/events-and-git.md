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
│   ├─ orchestra.agent       (agent events)            │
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

Every repo has a trunk (`main` or `master` — detected per repo). All code reaches trunk via pull request. No direct pushes to trunk.

---

## Sandbox Layout

The git clone and platform scratch space are **separate directories**. Agents work only in the repo; Orchestra metadata never lands in customer commits.

```
/sandbox/
  repo/                    ← git clone; agent session cwd
  .orchestra/              ← platform scratch (never committed)
    pr.md                  ← optional: agent-written PR draft
    handoff.json           ← worker-written at job exit
/tmp/                      ← prompts, logs
```

| Path | Writer | Committed? |
|------|--------|------------|
| `repo/**` | Agent (edit tools) | Yes — via worker auto-commit |
| `.orchestra/pr.md` | Agent (optional) | No — read by worker, stored in DB |
| `.orchestra/handoff.json` | Worker | No — emitted as `job.handoff` event |

Env vars injected by `entrypoint.sh`:

| Var | Example |
|-----|---------|
| `ORCHESTRA_REPO_DIR` | `/sandbox/repo` |
| `ORCHESTRA_SCRATCH_DIR` | `/sandbox/.orchestra` |
| `ORCHESTRA_BRANCH` | `orchestra/<jobId>` |

`/workspace` is a symlink to `repo/` for backward compatibility.

---

## Branch Naming

**Jobs (MVP):**

```
orchestra/<jobId>
```

Example: `orchestra/eb46d4738ee0`

**Tasks (scheduler, future):**

```
orchestra/<taskId>/<slug>
```

Examples:
```
orchestra/t-0042/add-settings-api
orchestra/t-0043/add-settings-ui
```

- Prefix `orchestra/` makes agent branches instantly identifiable
- `<jobId>` / `<taskId>` links the branch for traceability

---

## Worker Git Lifecycle (implemented)

Agents **must not** run `git commit`, `git push`, or `git checkout`. The worker owns git.

```
entrypoint.sh
  └─ clone/refresh repo → checkout -B orchestra/<jobId>

agent session (cwd = ORCHESTRA_REPO_DIR)
  └─ agent edits files only

worker.mjs — on agent_end and worker exit
  ├─ git add -A (if porcelain dirty)
  ├─ git commit -m "<built from summary + diff stat>"
  ├─ git push origin HEAD:orchestra/<jobId>
  ├─ emit git.branch-pushed { branch, commitSha }
  └─ emit job.handoff + worker.completed { handoff }
```

### Commit message (no subagent)

Built deterministically by the worker:

1. Subject: first `# heading` from `.orchestra/pr.md`, else first line of agent summary, else first line of job prompt
2. Body: agent summary (if different from subject) + `git diff --stat origin/<trunk>..HEAD`
3. Prefix: `[orchestra:<jobId>]`

### Agent PR draft (optional)

Autonomous directive may ask the agent to write `.orchestra/pr.md` when it made code changes:

```markdown
# Add limits and concurrency spec

## Summary
...

## Test plan
- [ ] ...
```

The worker reads this at exit. Processor stores `Job.PrDescription` and uses it when the human clicks **Create PR**.

---

## Branch Lifecycle per Job (MVP)

```
1. Human submits job
   └─ Sandbox clones repo, creates orchestra/<jobId>

2. Agent works in repo/
   └─ Worker commits + pushes on each turn end

3. Job completes (worker.completed)
   └─ Processor persists handoff → Job.ResultSummary, WorkBranch, GitCommitSha
   └─ Sandbox torn down

4. Human clicks Create PR
   └─ POST /api/jobs/{id}/pr
   └─ API calls GitHub/ADO REST (no second agent session)
   └─ emit pr.created, store Job.PrUrl

5. Review + merge (human or reviewer agent, V2)
```

---

## Branch Lifecycle per Task (scheduler, future)

```
1. Task assigned to Engineer agent
   └─ Scheduler provisions sandbox on orchestra/<taskId>/<slug>

2. Agent works; worker commits + pushes

3. Task completed → human or agent triggers PR

4. Review → merge → branch cleanup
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

## PR Creation (API — no agent session)

PRs are created **on human action** via the Orchestra API. The API uses stored credentials (GitHub/ADO PAT) and job handoff metadata. **No second sandbox or LLM call** is required to open a PR.

### Flow

```
[Create PR] in Job UI
  → POST /api/jobs/{id}/pr  { title?, description? }
  → PullRequestService resolves credential + provider
  → GitHub: POST /repos/{owner}/{repo}/pulls
     ADO:   POST .../_apis/git/repositories/{repo}/pullrequests
  → Job.PrUrl updated, JobEvent pr.created appended
  → Response { url, prId }
```

`orca git pr` calls the same endpoint from inside a sandbox (future task-linked jobs). When `Job.TaskId` is set, `pr.created` copies `Job.PrUrl` to the linked task's artifacts — task status unchanged by default ([task-job-lifecycle.md](task-job-lifecycle.md)).

### PR body template

```markdown
## Summary
{Job.PrDescription or Job.ResultSummary}

## Job
{Orchestra:PublicUrl}/jobs/{jobId}

## Branch
`orchestra/{jobId}` → `{trunk}`

## Commits
{commitSha}

---
*Created by Orchestra*
```

Request body may override `title` and `description` (UI preview/edit, P2).

### Events

| Event | When |
|-------|------|
| `git.branch-pushed` | Worker pushed `orchestra/<jobId>` |
| `job.handoff` | Worker exit — summary, diff stat, PR draft |
| `pr.created` | API / Processor auto-PR successfully opened PR |
| `pr.failed` | API could not open PR (branch missing, auth, etc.) |
| `pr.status-check` | Lazy refresh, post-`pr.created`, or future scheduler — asks Processor to poll provider |
| `pr.merged` | Status-check or webhook — PR merged into target branch |
| `pr.closed` | Status-check or webhook — PR closed/abandoned without merge |
| `pr.status-checked` | Status-check found PR still open (audit only) |

### Event deduplication (Processor)

Worker events arrive on **`job-events`** via Azure Service Bus (at-least-once delivery). If the Processor persists an event then throws before completing the message, Service Bus redelivers — previously causing duplicate rows (e.g. many `worker.completed` for one exit).

**Fix:**

1. Store Service Bus `MessageId` on `JobEvents.ServiceBusMessageId` (unique when set).
2. `TryAppendAsync` skips insert when `MessageId` already exists.
3. On redelivery of a terminal event for an already-terminal job, run **idempotent follow-ups** (auto-PR, task sync, sandbox delete) without re-appending.

Migration: `007_jobevents_message_id.sql` (SQL Server) / `006_jobevents_message_id.sql` (SQLite). Deploy via `./deploy.sh --api`; processor picks up code via `./deploy.sh --processor`.

### PR status pipeline (implemented)

All PR state transitions flow through **`job-events`** → Processor. Triggers are interchangeable; webhooks are optional acceleration. The API must not poll GitHub/ADO for PR status directly — it publishes `pr.status-check` only ([api-processor-boundary.md](api-processor-boundary.md)).

```
Trigger (any)                    Processor handler
─────────────────────────────────────────────────────────
GET /api/tasks*  ──► (display only; no PR enqueue)
POST /api/tasks/refresh-pr ──► pr.status-check ──► PullRequestService.GetStatus
pr.created       ──► pr.status-check       ├─ merged  → pr.merged → task Completed
(future) webhook ──► pr.merged / pr.closed ├─ closed  → pr.closed → task Failed
(future) scheduler ──► pr.status-check     └─ open    → pr.status-checked (no-op)
```

**Manual refresh (v1):** `POST /api/tasks/refresh-pr` (Task Board **Refresh PRs** button, `orca task refresh-pr`) publishes `pr.status-check` for each eligible task (`InReview` or `Assigned` with a completed job and open PR). Respects the same query filters as `GET /api/tasks` (`projectId`, `status`, `roleId`). Task Board still polls `GET /api/tasks` every ~5s for display only — it does **not** enqueue PR checks on each poll.

**Automatic follow-up:** Processor enqueues `pr.status-check` with `source: pr.created` immediately after auto-PR or manual PR create (one-shot).

**Throttle:** Processor skips provider API call if checked recently unless event data has `force: true` (manual refresh always sets `force: true`).

**Job columns:** `PrId`, `PrProvider`, `PrStatus` (`open` | `merged` | `closed`), `PrStatusCheckedAt`.

### Provider status mapping

| Provider | Merged | Closed (not merged) | Open |
|----------|--------|---------------------|------|
| GitHub | `state=closed` + `merged=true` | `state=closed` + `merged=false` | `state=open` |
| ADO | `status=completed` | `status=abandoned` | `status=active` |

### Future webhooks (P4)

```
POST /webhooks/github  → validate signature → resolve job by PrId + repo → publish pr.merged / pr.closed
POST /webhooks/ado     → same pattern
```

Processor handles webhook events identically to status-check outcomes (no second code path). Poll loop remains fallback when webhooks are not configured.

### What we explicitly do NOT do

- Spawn an agent to re-clone and summarize diff for PR text
- Commit `.orchestra/` files into the customer repo
- Auto-open PR without human click (MVP)

---

## Job Handoff Payload

Emitted on `worker.completed` and `job.handoff`:

```typescript
interface JobHandoff {
  jobId: string;
  workBranch: string;           // orchestra/<jobId>
  commitSha?: string;
  summary: string;              // last assistant message (stripped)
  prTitle?: string;             // from pr.md # heading
  prDescription?: string;       // from pr.md body or summary
  diffStat?: string;            // git diff --stat
  commitLog?: string;           // git log --oneline trunk..HEAD
}
```

Processor maps this to `Jobs` columns: `ResultSummary`, `PrDescription`, `WorkBranch`, `GitCommitSha`.

---

## Agent Identity in Git

All worker commits use a shared service identity:

```
Author: Orchestra Agent <orchestra-agent@orchestra.dev>
```

Example commit message:

```
[orchestra:eb46d4738ee0] spec: add limits and concurrency model

Implemented limits spec with feature gating and spawn budgets.

 spec/limits-and-concurrency.md | 139 +++++++++++++++++++++++----------
 spec/README.md                 |   2 +-
 2 files changed, 106 insertions(+), 35 deletions(-)
```

---

## Open Questions

| # | Question |
|---|---------|
| GQ-01 | ~~Push frequency~~ — **Resolved:** push on every `agent_end` + worker exit |
| GQ-02 | Who merges? MVP = human only. V2 = Integrator agent with policy checks |
| GQ-03 | ADO work item sync vs Orchestra as sole source of truth |
| GQ-04 | Branch policies (required reviewers, build validation) — PR must pass gates |
| GQ-05 | PR description preview/edit in UI before create (P2) |
| GQ-06 | Async `pr.create-requested` on Service Bus for retries (only if API timeouts) |
