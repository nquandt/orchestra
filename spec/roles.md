# Roles & Team Model

> **Status: first slice implemented (2026-07-11) — Engineer + Reviewer.** `RoleRegistry` defines the two built-in roles with system prompts injected into task-linked job prompts (`TaskJobService.BuildPrompt`). On `pr.created` for a task-linked job, `ReviewFollowUpService` creates an auto-continue Reviewer task (child of the engineer task, `createdBy: system:review-loop`, deduped) that the scheduler runs; the reviewer posts findings via `orca job pr-comment <job> --body-file <f>` (`POST /api/jobs/{id}/pr/comment`, GitHub + ADO) and a Task Board verdict via `orca task note`. Disable with `Orchestra:ReviewOnPrCreated=false`. Everything below beyond that slice (`allowedActions` enforcement, PO/Architect/Integrator, approval/rejection state machine, team templates) is **design, not implemented**.

## North Star

Orchestra models a **virtual development team**. Each agent has a role, and the orchestration system enforces the same workflow gates that a real team would follow: a PO writes requirements, an architect designs solutions, engineers implement, reviewers approve. The task graph encodes these handoffs as dependencies, and `mode` (auto-continue vs wait-for-human) controls where humans stay in the loop.

This is what makes Orchestra more than a task queue — it's a **team process engine** backed by agents.

---

## Roles

Roles define what an agent is responsible for and what tools/context/system prompt it receives.

```typescript
interface Role {
  id: string;
  name: string;                          // "Product Owner", "Architect", etc.
  systemPrompt: string;                  // injected into the agent session prompt
  description: string;                   // human-readable purpose
  skills?: string[];                     // agent skills to load
  tools?: string[];                      // agent tools to enable/restrict
  allowedActions: AgentAction[];         // what this role can do in the task system
  modelPreference?: string;              // some roles may want stronger models
}

type AgentAction =
  | "create_task"          // can decompose work into subtasks
  | "assign_role"          // can set the role on a task it creates
  | "approve_task"         // can mark a task as approved / move it forward
  | "reject_task"          // can send a task back with feedback
  | "create_branch"        // can create a git branch
  | "create_pr"            // can open a pull request
  | "merge_pr"             // can merge (likely human-only in MVP)
  | "modify_code"          // can read + edit + write + bash
  | "read_only";           // can read code but not modify
```

### Built-in Roles

| Role | Responsibility | Key Actions | Human Parallel |
|------|---------------|-------------|----------------|
| **Product Owner** | Decomposes high-level requirements into user stories / tasks. Defines acceptance criteria. Prioritizes backlog. | `create_task`, `assign_role`, `approve_task`, `reject_task` | PO / PM |
| **Architect** | Analyzes technical approach. Creates design tasks. Defines interfaces and contracts between components. Reviews integration. | `create_task`, `assign_role`, `approve_task`, `reject_task`, `read_only` | Tech Lead / Architect |
| **Engineer** | Implements a specific task. Writes code, tests, docs. Can spawn sub-tasks if work is larger than expected. | `create_task`, `modify_code`, `create_branch`, `create_pr` | Developer |
| **Reviewer** | Reviews completed work. Approves or rejects with feedback. Does not modify code directly. | `approve_task`, `reject_task`, `read_only` | Code Reviewer / QA |
| **Integrator** | Runs after parallel work completes. Merges branches, resolves conflicts, runs integration tests. | `modify_code`, `create_pr`, `approve_task`, `reject_task` | Release Engineer |

> **Reviewer read-only enforcement — alternative to tool blocking:** rather than hard-blocking edit tools for the Reviewer role, if a reviewer agent does make file changes we can capture the diff at session end and submit it as **code change suggestions on the PR** (GitHub suggested changes / ADO comment with patch) instead of pushing commits. The reviewer stays advisory — the engineer or human accepts suggestions — but nothing the reviewer produced is lost. Prompt-level "do not modify code" remains the first line; diff-capture is the safety net.

---

## Workflow: How Roles Interact via the Task Graph

### Example: "Add user settings page"

```
Human submits: "Add a user settings page where users can update their profile and notification preferences"
    │
    ▼
┌─────────────────────────────────────────┐
│  PO Agent                               │  role: product-owner
│  "Decompose into user stories"          │  mode: auto-continue
│                                         │
│  Creates:                               │
│   ├─ US-1: "Design settings page API"   │  role: architect
│   ├─ US-2: "Build settings API"         │  role: engineer, depends: [US-1]
│   ├─ US-3: "Build settings UI"          │  role: engineer, depends: [US-1]
│   ├─ US-4: "Review + integrate"         │  role: integrator, depends: [US-2, US-3]
│   └─ US-5: "Final review"              │  role: reviewer, depends: [US-4]
│                                         │       mode: wait-for-human
└─────────────────────────────────────────┘
    │
    ▼ (US-1 is ready immediately)
┌─────────────────────────────────────────┐
│  Architect Agent                        │  role: architect
│  "Design settings API contract"         │
│                                         │
│  Output: API spec, component sketch,    │
│  data model. Written to repo or task    │
│  result artifact.                       │
└─────────────────────────────────────────┘
    │
    ├──────────────────┐ (US-2 and US-3 now ready — parallel)
    ▼                  ▼
┌──────────────┐  ┌──────────────┐
│ Engineer #1  │  │ Engineer #2  │   Each in its own sandbox + branch
│ Build API    │  │ Build UI     │
└──────┬───────┘  └──────┬───────┘
       │                 │
       └────────┬────────┘ (both done → US-4 ready)
                ▼
┌─────────────────────────────────────────┐
│  Integrator Agent                       │
│  Merge branches, resolve conflicts,     │
│  run tests, create PR                   │
└─────────────────────────────────────────┘
                │
                ▼ (US-5 ready, but mode=wait-for-human)
        ┌───────────────┐
        │ Human reviews  │  Notification in UI
        │ Approves / ←──│  Reject sends feedback → re-run
        └───────┬───────┘
                ▼
┌─────────────────────────────────────────┐
│  Reviewer Agent                         │
│  Final code review, style, tests,       │
│  documentation check                    │
└─────────────────────────────────────────┘
```

---

## Role Assignment

Tasks carry a `roleId` that determines which agent configuration executes them.

### Assignment flow

1. **Human submits root task** — no role (or role = `product-owner` by default)
2. **PO agent decomposes** — assigns roles to child tasks via `create_task(role: "architect")`
3. **Scheduler picks up task** — loads the role's system prompt, skills, tools, and model preference into the agent session
4. **Agent executes within role constraints** — the role's `allowedActions` are enforced by the task API (e.g., an engineer can `create_task` but not `approve_task`)

> **Where `allowedActions` gets enforced (ADR-16).** [openspecs/access-control.md](openspecs/access-control.md) gives this its first real enforcement point. Agent *identity capabilities* are the durable, per-principal ceiling checked at the API; `allowedActions` is per-task intent; the effective set is the **intersection**, computed when the job's token is minted. So a Reviewer role running on an identity that lacks `pr.merge` cannot merge no matter what the role says, and an identity holding `pr.merge` still cannot merge while executing a Reviewer task. That also means the "Reviewer read-only enforcement" note above is answered by capability subtraction at the API rather than by blocking edit tools in the sandbox — diff-capture-as-PR-suggestions remains the complement for changes a reviewer produces anyway.
>
> **Correction (2026-08-05, ADR-20 decision 3).** The last sentence claims more than capability subtraction delivers. `Capabilities` gate *Orchestra API verbs* — `pr.merge`, `task.create`, `repo.write` as an API action — and **not** the agent's local tools. `read_only` maps to an empty capability set (`RoleActions`, `Capabilities.cs:67-113`), which removes a reviewer's ability to *call the API* to merge or push, and does nothing to stop it calling `edit` or `write` on the checkout; `JobCapabilityResolver.cs:155-167` says as much. So the Reviewer is read-only at the platform boundary and not in the sandbox. [openspecs/agent-modes.md](openspecs/agent-modes.md) supplies the missing half — the Reviewer should run `AgentMode = plan`, whose tool set omits `write`/`edit`/`git-commit` outright. Until that lands, treat reviewer read-only as prompt-level plus API subtraction, which is what it actually is.
>
> **The missing half now exists (2026-08-05).** `AgentMode = plan` is implemented and enforced by tool gating, and a plan-mode session is proven to leave the working tree byte-identical. Making the Reviewer role *use* it — resolving `read_only` to `plan` in `JobCapabilityResolver` — is a one-line change plus a test, and is deliberately **not** done here: it changes what an existing role does to every job already running under it, which deserves its own change and its own evidence. The sentence above is still accurate about today's behavior.

### Custom roles

Projects can define custom roles beyond the builtins:

```typescript
// Project-level role override
{
  id: "security-reviewer",
  name: "Security Reviewer",
  systemPrompt: "You are a security-focused code reviewer. Look for...",
  skills: ["owasp-top-10"],
  allowedActions: ["approve_task", "reject_task", "read_only", "create_task"],
  modelPreference: "claude-sonnet"   // cost-effective for review
}
```

---

## Feedback Loops

Roles enable structured feedback, not just pass/fail.

### Rejection flow

When a Reviewer rejects a task:

```typescript
interface TaskRejection {
  taskId: string;
  rejectedBy: string;          // role + agent/human
  reason: string;              // natural language feedback
  severity: "rework" | "redesign";
  
  // "rework" → same engineer re-runs with feedback injected as context
  // "redesign" → kicks back to architect for re-planning
}
```

The scheduler handles this:
- `rework` → task status resets to `ready`, feedback appended to description, same role
- `redesign` → new task created for the architect, original task blocked on it

### Approval flow

```typescript
interface TaskApproval {
  taskId: string;
  approvedBy: string;
  notes?: string;              // optional "looks good, minor nit on line 42"
}
```

Approval transitions dependents to `ready` (or `waiting-human` per their mode).

---

## Context Propagation

A key difference from a dumb task queue: **downstream agents see the work product of upstream agents.**

| What | How |
|------|-----|
| Architect's design → Engineer | Task result artifacts (spec, API contract) are injected as context files into the engineer's agent session |
| Engineer's code → Reviewer | Reviewer's session starts with the diff / PR as context |
| Parallel engineers → Integrator | Integrator gets all branch names + task summaries as context |
| Rejection feedback → Re-run | Feedback is prepended to the task description on retry |

Implementation: the scheduler reads `TaskResult.artifacts` from completed dependencies and passes them as context files into the agent session (harness).

---

## Relation to Task System

This doc extends [tasks.md](tasks.md). The `Task` type gains:

```typescript
// Added fields
interface Task {
  // ... existing fields ...
  roleId: string;                        // which role executes this task
  contextFromDependencies: boolean;      // inject dep results as context (default: true)
  feedback?: TaskRejection[];            // rejection history
  approvals?: TaskApproval[];            // approval records
  gitBranch?: string;                    // branch this task works on
}
```

---

## Team Templates

For common patterns, pre-defined team templates:

```typescript
interface TeamTemplate {
  id: string;
  name: string;
  roles: Role[];
  defaultWorkflow: WorkflowStep[];      // the standard decomposition pattern
}

// Example: "Standard Feature Team"
{
  roles: ["product-owner", "architect", "engineer", "reviewer", "integrator"],
  defaultWorkflow: [
    { role: "product-owner", action: "decompose" },
    { role: "architect", action: "design", dependsOn: "decompose" },
    { role: "engineer", action: "implement", dependsOn: "design", parallel: true },
    { role: "integrator", action: "integrate", dependsOn: "implement" },
    { role: "reviewer", action: "review", dependsOn: "integrate", mode: "wait-for-human" }
  ]
}
```

---

## Open Questions

| # | Question |
|---|---------|
| RQ-01 | Should roles map 1:1 to agent/subagent definitions in `@orchestra/agent`? |
| RQ-02 | How do we handle git branching strategy? One branch per engineer task? Feature branch per root task? |
| RQ-03 | Should the PO decomposition be opinionated (follow the team template) or freeform (PO decides structure)? |
| RQ-04 | How much autonomy does each role get over model selection? Architect might want a stronger reasoning model; engineer might be fine with a faster one. |
| RQ-05 | Should approval/rejection be agent-only, human-only, or configurable per role? |
