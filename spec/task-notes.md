# Task Agent Notes

> **Status: implemented.** Agents record findings on tasks via `orca task note` without changing task status. Stored in `AgentTask.ResultSummary` (and optional `ResultArtifacts`).

See also: [tasks.md](tasks.md), [task-job-lifecycle.md](task-job-lifecycle.md), [cli.md](cli.md).

---

## Problem

Task-linked jobs often produce **no PR** — validation, audit, and review work. Without explicit notes, humans cannot tell whether a completed sandbox did the right work or exited empty-handed.

PR links and git metadata alone are insufficient for read-only tasks.

---

## Data model

| Field | Purpose |
|-------|---------|
| `ResultSummary` | Agent-written notes (findings, pass/fail, file paths, gaps) |
| `ResultArtifacts` | Optional JSON array of paths, doc links, PR URLs |

No new DB columns. The Task Board labels this **Agent notes**.

---

## Commands

### `orca task note` — leave notes without completing

Use when the task should **not** close immediately (typical for `wait-for-human`):

```bash
orca task note --summary "Validated JobView SSE:
- message_update: OK
- tool_execution_*: OK
- extension_ui_request: HITL dialog renders
- Gap: none"
```

Options:

| Flag | Description |
|------|-------------|
| `--summary <text>` | Notes body (required unless `--artifact` given) |
| `--artifact <path...>` | Repeatable paths or URLs |
| `--append` | Append to existing summary (newline-separated) |
| `--task-id <id>` | Task ID (default: `$ORCA_TASK_ID`) |

**Does not** change `status`. Job exit + Processor still drives `Assigned` → `WaitingHuman` (or `InReview` when commits were pushed).

### `orca task complete` — close the task

Use for **`auto-continue`** implementation tasks that should finish and unlock dependents:

```bash
orca task complete --summary "Built settings API; 12 tests pass" --artifact src/Settings.cs
```

Sets `status = Completed` and records summary/artifacts.

### `orca task fail` — blocked or wrong outcome

```bash
orca task fail --reason "Schema conflict in migration 004"
```

---

## Agent workflow (sandbox)

When `ORCA_TASK_ID` is injected:

1. Do the work (read code, validate, implement, etc.).
2. **Before the final turn ends**, leave notes:
   - **`wait-for-human`** (default): `orca task note --summary "..."`
   - **`auto-continue`**: `orca task complete --summary "..."`
3. Exit — Orchestra syncs job → task status.

Validation-only runs **must** still call `orca task note` even when there are no file changes.

The worker prompt includes a **TASK NOTES** block when `ORCA_TASK_ID` is set. On exit, if the agent wrote a handoff summary but did not call `orca task note`, the worker may POST notes with `onlyIfEmpty: true` as a fallback.

---

## API

```http
POST /api/tasks/{id}/note
Content-Type: application/json

{
  "summary": "findings...",
  "artifacts": ["src/Orchestra.Web/JobView.tsx"],
  "append": false,
  "onlyIfEmpty": false
}
```

| Field | Behavior |
|-------|----------|
| `summary` | Sets or appends `ResultSummary` |
| `artifacts` | Merged into existing JSON artifact list (deduped) |
| `append` | When true, append summary after existing text |
| `onlyIfEmpty` | When true, skip summary update if `ResultSummary` already set (worker fallback) |

Response: updated task object (same shape as `GET /api/tasks/{id}`).

**Does not** change task status, `CompletedAt`, or dependency unlock.

---

## Human workflow (Task Board)

1. Agent job completes → task → `WaitingHuman` (no PR) or `InReview` (PR open).
2. Human opens task detail → reads **Agent notes**.
3. **Approve & re-queue** or **Mark completed** / **Mark failed** as appropriate.

Humans can still complete with their own summary via **Mark completed**; agent notes remain visible unless overwritten by `complete`.

---

## Events (future)

Optional P2: emit `task.noted` on Service Bus for activity feed. Not required for MVP.

---

## Decisions

| # | Decision |
|---|----------|
| TN-01 | Reuse `ResultSummary` — no separate `Notes` column |
| TN-02 | `note` never completes the task; `complete` always does |
| TN-03 | Worker fallback uses `onlyIfEmpty` to avoid clobbering agent CLI notes |
| TN-04 | Resolves [TJQ-03](task-job-lifecycle.md): agents should note before exit; `complete` only for `auto-continue` |
