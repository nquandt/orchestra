# OpenSpec: Job Continuation — resume work from a terminal job

**Status:** Implemented (2026-07-16)
**Owner:** Orchestra API / CLI
**Date:** 2026-07-16

## Summary

Let a developer start a **new autonomous job** that picks up incomplete work from a **completed, failed, or cancelled** job — on the **same work branch**, with prior-run context injected into the prompt. This complements:

- **In-session follow-up** — for running/paused jobs (`POST /api/jobs/{id}/follow-up`)
- **Remote session attach** — for live interactive sessions (`orca agent tui --attach`)
- **Failure follow-up tasks** — system-created child tasks (new branch) for failed task-linked jobs

## Problem

Autonomous jobs exit when the worker finishes; the sandbox is deleted. If the agent marked a job complete but the PR is incomplete, there was no first-class way to continue on `orchestra/{jobId}` with transcript context — only manual task descriptions or `orca agent tui --remote <branch>`.

## Goals

- **`POST /api/jobs/{id}/continue`** — create a new queued job from a terminal source job
- **`orca job continue <id> [--prompt "..."]`** — CLI wrapper
- **Same work branch** — sandbox clones `source.WorkBranch` (or `orchestra/{sourceId}` fallback) via `ORCHESTRA_WORK_BRANCH`
- **Prompt injection** — prior summary, branch/PR/commit, last assistant message, original task prompt, optional user instructions
- **Task re-link** — when source has `TaskId`, assign the new job and set task → `Assigned`

## Non-goals

- Resuming the **same sandbox** or agent in-memory history (prompt injection only in v1)
- Continuing **remote sessions** as autonomous jobs (use attach)
- Forking transcript into a new remote session (future spec)
- Auto-continuing when agent exits prematurely (still requires explicit human trigger)

## API

```http
POST /api/jobs/{id}/continue
  body: { prompt?: string, model?: string }
  → 201 { job, task }
```

Validation:

| Condition | Response |
|-----------|----------|
| Source not found | 404 |
| Source `Running` / `Paused` / `WaitingHuman` | 400 — use follow-up |
| Source is remote session | 400 — use attach |
| Source terminal, has repo | 201 — new job queued |

## Sandbox behavior

When `job.WorkBranch` is preset and differs from `orchestra/{job.Id}`, provisioners set `ORCHESTRA_WORK_BRANCH`. Worker `prepareRepoAt()` clones the existing origin branch (same path as remote sessions).

Continuation jobs (`createdBy: continued-from:{sourceId}`) also receive:
- `JOB_CREATED_BY` env for worker detection
- **160** max tool steps per turn (vs 80 default) via `JOB_MAX_TOOL_STEPS` / `resolveMaxToolSteps()`
- Up to **3** autonomous step-limit retries (`harness.auto_continue` reason `step_limit`) before escalating to `WaitingHuman`

Autonomous worker prompts steer file refactors toward **write/edit** tools (not awk/sed line-slicing).

## Related docs

- [task-job-lifecycle.md](../task-job-lifecycle.md) — TJQ-02 (task re-run still uses new branch; continue is the same-branch exception)
- [remote-sessions.md](remote-sessions.md) — interactive continuation on a branch
- [session-attach.md](session-attach.md) — reconnect to live sessions
- [cli.md](../cli.md) — `orca job continue`
