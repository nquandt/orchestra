# OpenSpec: Remote Sessions — `orca agent tui --remote`

**Status:** Implemented (v1) — 2026-07-13
**Owner:** Orchestra agent clients / worker
**Date:** 2026-07-13

## Summary

Let a developer run the normal interactive `orca agent tui` experience while the agent itself executes on an Azure sandbox (same provisioning path as cloud jobs). The local TUI becomes a thin client: it streams events from the remote session, and follow-ups / steering / HITL answers flow back over the existing job command channel. Collaboration between the developer and the remote agent is mediated entirely through a git branch — the sandbox commits and pushes at every turn boundary, and fetches before every turn so the developer can pull, edit, push, and continue the session.

This is **not** another autonomous jobs worker. The jobs worker is optimized to complete a task independently (auto-continue nudges, auto-PR, short HITL patience). A remote session is the same interactive session a developer would run locally, just executing on a different computer.

## Problem

Today the only way to run the agent on cloud compute is to submit a job, which runs autonomously and opens its own PR. There is no way to have an *interactive*, steerable session that doesn't consume the developer's laptop (battery, network, uptime) — and no way to hand a session's working state back and forth between the developer and the agent mid-flight. `createRemoteSession()` in `@orchestra/agent-client` is a stub, and `orca agent tui --remote` prints "not implemented" ([agent-clients.md](../agent-clients.md), [agent-tui.md](../agent-tui.md)).

## Goals

- `orca agent tui --remote` (flag at TUI create/open time) runs the session's agent loop on an ACA sandbox while the local TUI renders and drives it, with the **same** interaction model as a local session: follow-ups, steering, answering questions.
- Harness runs in `interactive` mode on the sandbox — no autonomous auto-continue nudges, and a much longer human-in-the-loop / idle threshold than the jobs worker.
- **Branch-mediated state.** No local pending changes are shipped to the sandbox. The work must live on a pushed branch; the sandbox clones/checks out that branch.
- **Commit every turn.** The worker auto-commits and pushes at every turn boundary (even non-final work), so the developer can pull the branch between turns.
- **Fetch every turn.** Before each turn, the worker runs `git fetch` + fast-forward on the session branch; if remote commits landed since the last turn, the next turn's prompt includes a hint that the human pushed changes (with a short summary, e.g. `git log --oneline` of the new commits).
- **Explicit PR.** No auto-PR at session end. A `/pr` slash command in the TUI creates the pull request on demand (via the existing `POST /api/jobs/{id}/pr` path).

## Non-goals (future improvements, not v1)

- Reconnecting to / resuming a remote session from a fresh TUI (`orca agent tui --attach <id>`), listing live remote sessions, or forking a session. The v1 protocol should not *preclude* these, but they are out of scope. → Now specced: [session-attach.md](session-attach.md); web observability: [sessions-web-ui.md](sessions-web-ui.md).
- Local↔remote pending-change sync (rsync/watch of uncommitted files). Git branch is the only sync channel.
- Tauri / web clients for remote sessions (they inherit this for free via `@orchestra/agent-client/remote` later).
- Changing the autonomous jobs worker's behavior.

## Relationship to the jobs worker

| Concern | Jobs worker (today) | Remote session |
|---------|--------------------|----------------|
| Harness mode | `autonomous` | `interactive` |
| Follow-ups | Service Bus `follow_up`/`steer`, optional | Primary interaction channel (TUI input) |
| HITL / idle patience | Short — job should finish on its own | Long — session waits for the human between turns |
| Commit cadence | On `agent_end` / worker exit | Every turn boundary |
| Git fetch | Clone once at start | Fetch + hint before every turn |
| Branch | `orchestra/<jobId>`, created by worker | Developer-specified existing branch (pushed before start) |
| PR | Auto-PR from `.orchestra/pr.md` | Only on explicit `/pr` command |
| Session end | Idle exit on clean completion | Explicit `/quit` (or long idle timeout as safety net) |

The runtime is shared: same `@orchestra/harness`, same Worker adapter (SB sink, git handoff), same sandbox provisioning. The differences are configuration (`mode`, timeouts, commit cadence, auto-PR off) plus the new fetch-and-hint step.

## Requirements

### CLI / TUI

1. `orca agent tui --remote` starts a remote session; the TUI shell is unchanged — only the session factory swaps (`createLocalSession` → `createRemoteSession`), per the existing guardrail in [agent-clients.md](../agent-clients.md).
2. Branch lifecycle belongs to the **sandbox**, not the CLI (revised 2026-07-13). The local CLI is read-only: it names the session branch, sends it in the create payload, and warns about local state; the worker's bootstrap decides what git operations are needed.
   - *CLI naming:* `--remote <branch>` uses that name (trunk rejected); bare `--remote` uses the current feature branch, or generates `remote/<timestamp>` when on the trunk/detached HEAD.
   - *CLI warnings (never errors, never fixes):* branch missing from origin ("sandbox will create it from the trunk"), local-only commits, dirty tree, unpushed commits — all surfaced as notices describing what the session won't contain.
   - *Sandbox bootstrap:* one `ls-remote --symref` learns the trunk and whether the session branch exists on origin. Existing branch → clone it (full history) and work on it directly. Missing branch → clone the trunk, `checkout -B <branch>`, and push it to origin immediately so the developer can pull it between turns.
3. The TUI shows a clear "remote" indicator (session id, sandbox status: provisioning → ready → running → waiting).
4. New slash command `/pr [title]` — creates the PR for the session branch via the API. Available in remote sessions v1; a local-session equivalent may follow.

### API / session lifecycle

**Sessions are not jobs** (ADR, 2026-07-13): jobs are *autonomous runs*; a session is a developer's *live agent loop* on a cloud sandbox. Sessions get their own API surface — `POST /api/sessions`, `GET /api/sessions[/{id}]`, `GET /api/sessions/{id}/events` (SSE), `POST /api/sessions/{id}/follow-up`, `DELETE /api/sessions/{id}`, `POST /api/sessions/{id}/pr` — and are invisible on `/api/jobs` (and vice versa: `POST /api/jobs` rejects session creation). The two share the execution substrate (sandbox provisioning, Service Bus events/commands, event persistence); today a session is stored as a Jobs row with `SessionKind='remote'`, which is an implementation detail behind the sessions surface and can move to its own table when attach/fork lands.

5. `POST /api/sessions` provisions a sandbox and starts the Worker with an interactive-session profile (no auto-PR, no job-completion follow-ups).
6. Event streaming uses `GET /api/sessions/{id}/events` (SSE with `?since=` resume) feeding the shared `event-reducer`.
7. Interaction uses `POST /api/sessions/{id}/follow-up`; `DELETE /api/sessions/{id}` ends the session (worker pushes and exits).
8. `createRemoteSession()` implements `AgentSessionClient` over the sessions endpoints, including SSE reconnect with `since` on transient drops.

### Worker / harness (interactive-session profile)

9. `HarnessConfig.mode = "interactive"`: no auto-continue nudges; the loop blocks on `FollowUpSource.next()` between turns.
10. Timeouts: `idleTimeoutMs` and the `WORKER_TIMEOUT_MS` hard cap get remote-session defaults measured in hours, not minutes (exact values TBD; must be configurable). Idle expiry ends the session gracefully: final commit+push, `job.handoff`, sandbox delete.
11. **Turn-boundary git protocol** (worker-owned; agents still never run git):
    - *After each turn:* if the tree is dirty, `git add -A && git commit && git push origin HEAD:<branch>`. Commit subject derived from the turn's assistant summary, prefixed `[orchestra:<sessionId>]`. Emit `git.branch-pushed`.
    - *Before each turn:* `git fetch origin <branch>`; if the remote is ahead, fast-forward (local sandbox commits were already pushed, so FF should always succeed — see open question on divergence) and prepend a directive to the next prompt: "Remote changes were pushed to this branch since your last turn: <oneline log>. Review them before continuing."
12. No auto-PR at session end. `.orchestra/pr.md` remains supported as a PR-draft scratch file consumed by `/pr`.

### Events

13. Session lifecycle emits the existing sandbox/agent events; add nothing new except (optionally) `session.remote-sync` when a pre-turn fetch pulls human commits, so the feed shows the back-and-forth.

## Acceptance criteria

- From a feature branch with a clean tree, `orca agent tui --remote` provisions a sandbox, streams the session live into the local TUI, and the user can send follow-ups and answer NEEDS_HUMAN prompts exactly as in a local session.
- After every agent turn, the branch on the remote has a new commit reflecting the sandbox's work.
- Pushing a commit to the branch from the laptop between turns results in the agent's next turn seeing the change and being told about it.
- `/pr` from the TUI opens a pull request for the branch; no PR is created without it.
- Quitting the TUI (or idle timeout) ends the session with a final commit/push and sandbox cleanup; autonomous job behavior is unaffected.

## Decisions (resolved 2026-07-13)

- **Divergence handling:** force-push / history rewrites are out of scope — the protocol never rewrites history and we don't expect humans to. If the pre-turn fetch can't fast-forward (e.g. concurrent commits on both sides), the worker attempts a normal `git merge`; on conflicts it does **not** resolve them itself — it hands the conflict to the agent in the next turn's prompt ("the branch has conflicting remote changes; resolve the merge") and the agent resolves it like any other edit task, with the worker committing the merge at the turn boundary.
- **Commit granularity:** keep per-turn commits; never auto-squash. The agent's turn-by-turn commit trail is valuable information for consumers of the branch. Squashing is a merge-time policy: `/pr` sets PR autocomplete to squash-merge where the platform supports it, and the approving team can adjust.
- **Detach vs cancel (v1):** TUI exit ends the session gracefully — final commit/push, `job.handoff`, sandbox delete. `--attach`/detach is the natural follow-on; the sessionKind/job model doesn't preclude it.
- **Entity modeling (v1, revised 2026-07-13):** sessions are a first-class API concept (`/api/sessions`) separate from jobs — jobs are autonomous runs, sessions are not jobs. Storage still shares the Jobs table via the `SessionKind` discriminator as an implementation detail; a dedicated table comes with attach/fork.
- **Cost controls (v1):** rely on the (configurable) idle timeout to reap warm sandboxes. A parked state (snapshot + deallocate, resume on follow-up) is a future improvement.
- **Fork/resume persistence:** deferred. Events are already persisted per turn via the existing pipeline; anything more (transcript snapshots) waits for the attach/fork spec.

## Related docs

- [agent-clients.md](../agent-clients.md) — `createRemoteSession` stub and planned flow this spec implements
- [agent-harness.md](../agent-harness.md) — `interactive` vs `autonomous` modes
- [agent-tui.md](../agent-tui.md) — TUI shell, `--remote` placeholder
- [events-and-git.md](../events-and-git.md) — worker git lifecycle this spec extends
- [command-pattern.md](../command-pattern.md) — slash-command grammar for `/pr`
