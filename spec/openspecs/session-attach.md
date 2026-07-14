# OpenSpec: Session Attach — reconnect, list, and detach for remote sessions

**Status:** Implemented (2026-07-13) — see Implementation notes
**Owner:** Orchestra agent clients / API
**Date:** 2026-07-13

## Summary

Let a developer disconnect from a running remote session and reconnect later — from the same laptop or a different one — picking up the full transcript and continuing the conversation. Today closing the TUI *ends* the session (v1 decision: TUI exit sends cancel); this spec flips the default to **detach** and adds `--attach`, session listing, and the transcript-rehydration needed to make reconnection feel seamless.

## Problem

Remote sessions execute on cloud sandboxes precisely so they don't depend on the developer's laptop — but v1 ties the session's *lifetime* to the TUI process anyway. Closing the terminal (or losing a connection, or switching machines) kills the sandbox mid-thought. There's also no way to see which sessions are running: `GET /api/sessions` exists but has no CLI/TUI surface.

The building blocks already exist: sessions survive on the sandbox independently of any client (the worker blocks on Service Bus follow-ups with hours-scale idle timeouts), all events are persisted per session, and the SSE endpoint supports `?since=` resume. What's missing is client-side rehydration and the lifecycle policy change.

## Goals

- **Detach by default.** Quitting the TUI (`/exit`, Ctrl+C) leaves the session running until its idle timeout. An explicit `/end` (and `orca session end <id>`) performs today's cancel + final push + sandbox delete.
- **`orca agent tui --attach [id]`** reconnects to a running session: with an id, attach directly; without, pick from a list of the caller's live sessions.
- **`orca session list`** (and `/sessions` in the TUI) shows live and recent sessions: id, branch, status, last activity, model.
- **Transcript rehydration.** On attach, the client fetches the persisted event log (`GET /api/jobs/{id}/event-log` or a sessions-scoped equivalent) and replays it through the shared event-reducer before switching to live SSE with `?since=<last replayed id>` — the TUI shows the full conversation, not just new events.
- **Single-writer sanity.** Two clients attached to one session must not corrupt anything (follow-ups are a queue; events fan out) — but v1 of attach may simply warn when another consumer is streaming.

## Non-goals

- **Fork** (branch a session's transcript + sandbox state into a new session) — future spec; attach's rehydration work is a prerequisite.
- Parked/deallocated sandboxes that resume on demand (cost work — related but separable; see remote-sessions.md decisions).
- Multi-user collaboration on one session (beyond the warning above).

## Requirements

1. `RemoteSession` accepts an existing session id (`opts.jobId` already exists) and performs rehydration: fetch event log → `applyHarnessEvents` → open SSE with `since`.
2. `DELETE /api/sessions/{id}` remains "end session". TUI exit no longer calls it; a new `/end` slash command and `orca session end <id>` do.
3. `orca session list` renders `GET /api/sessions` (already implemented) with a `--all` flag for ended sessions.
4. Detached sessions keep committing/pushing per turn; the idle timeout is the only reaper. The TUI shows the idle deadline ("session idles out in ~3h") so detach isn't a silent cost leak.
5. Attach works across machines: no local state is required beyond `orca` auth + the session id (the branch checkout is optional, as established by the origin-only branch model).

## Acceptance criteria

- Start a session, send a message, quit the TUI, run `orca agent tui --attach <id>` from a fresh terminal: full transcript appears, a follow-up continues the same agent conversation.
- `orca session list` shows the running session; after `/end`, it shows as ended and the sandbox is deleted.
- Killing the TUI process (not `/end`) leaves the worker running — verified by sending a follow-up via the API afterward.

## Implementation notes (2026-07-13)

- **API:** `GET /api/sessions/{id}/event-log` added (sessions-scoped mirror of the
  jobs endpoint) so attach never touches the `/api/jobs` surface.
- **Client:** `RemoteSession.start()` with `opts.jobId` rehydrates: `GET
  /api/sessions/{id}` (status check) → `GET …/event-log` → replay through the
  same reordering-tolerant path as live SSE (`applyEventRecord`; late
  `message_update` after `message_end` is dropped in history too) → SSE with
  `?since=<last replayed id>`. Attaching to a terminal session renders the
  transcript and reports "ended" without opening SSE.
- **CLI:** `orca agent tui --attach <id>` (id is a positional, like `--remote
  [branch]`); `orca session list [--all] / show <id> / end <id>`.
- **TUI:** `/exit` and Ctrl+C detach remote sessions (dispose only; a reattach
  hint with the session id prints after exit); `/end` performs cancel + exit.
  Local sessions keep abort-on-exit.
- **Deferred within this spec:** interactive picker for `--attach` with no id
  (error directs to `orca session list`); `/sessions` inside the TUI; showing
  the idle-timeout deadline (worker-side value isn't surfaced in the API yet);
  the multi-client "another consumer is streaming" warning.

## Open questions

- Does `event-log` replay scale for long sessions (hundreds of tool events)? May need a `?tail=` or snapshotting before fork lands.
- Should attach be offered automatically when `--remote` is run and a live session already exists for the current repo/branch?

## Related docs

- [remote-sessions.md](remote-sessions.md) — v1 (detach-on-exit was an explicit v1 simplification)
- [agent-clients.md](../agent-clients.md) — `RemoteSession` client this extends
