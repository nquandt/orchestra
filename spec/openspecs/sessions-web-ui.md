# OpenSpec: Sessions view in the web UI

**Status:** Implemented (2026-07-14) — absorbed as Phase W1 of [web-portal-agent.md](web-portal-agent.md)

## Implementation notes (2026-07-14)

- `/sessions` + `/sessions/{id}` shipped in Orchestra.Web; the detail page uses the
  shared `RemoteSession` client (attach: event-log replay → SSE `?since=`), not a
  parallel assembler. Follow-up input shipped in v1 (open question resolved: yes),
  without an origin marker yet (deferred to W2's `origin` field).
- `@orchestra/harness` gained a `./turn-outcome` subpath export so browser bundles
  don't pull the harness/agent chain; the API Dockerfile copies
  Agent/Harness/AgentClient sources for the SPA build stage.
- Deferred: `JobView` reducer migration (JobView still renders extra event types —
  hitl `extension_ui_request`, `agent_log`, steer-vs-follow-up — that the reducer
  doesn't cover yet); ended-session diff view.
**Owner:** Orchestra web
**Date:** 2026-07-13

## Summary

Give interactive remote sessions a home in the web UI. Since the sessions/jobs split (`/api/sessions`, spec/openspecs/remote-sessions.md), remote sessions are intentionally excluded from the jobs dashboard — which currently means they're invisible in the browser entirely. Add a Sessions list and a session detail view with the live transcript, reusing the existing job event SSE plumbing.

## Problem

Remote sessions are created and driven from the TUI, but observability shouldn't require a terminal: a teammate (or the same developer on another device) should be able to open the web UI and see what a session is doing, read the conversation, and take the two session-level actions that make sense remotely (end it, open its PR). Today `GET /api/sessions` exists with no consumer besides the CLI.

## Goals

- **Sessions list page** (`/sessions`): id, branch, status, model, created/last-activity, PR link when one exists. Data from `GET /api/sessions`.
- **Session detail page** (`/sessions/{id}`): live transcript streamed from `GET /api/sessions/{id}/events` (SSE) — rendered via the shared `@orchestra/agent-client` event-reducer rather than a parallel assembler (the reducer migration already flagged in [agent-clients.md](../agent-clients.md) for `JobView`).
- **Actions:** End session (`DELETE /api/sessions/{id}`, with confirmation), Create PR (`POST /api/sessions/{id}/pr`). Follow-up input is a stretch goal (see open questions).
- Navigation entry alongside Jobs/Tasks, consistent with [ui-navigation.md](../ui-navigation.md).

## Non-goals

- A full web chat client replacing the TUI (follow-up input may come later; the TUI remains the primary driver).
- Session creation from the web (sessions are branch-mediated and start from a developer's repo context).
- Historical analytics/metrics over sessions.

## Requirements

1. Reuse `SessionResponse` from the API contract (generated types per ADR-14 once available; hand-typed until then).
2. Transcript rendering uses `reduceHarnessEvent`/`applyHarnessEvents` from `@orchestra/agent-client` — no new event-assembly logic in Web. Rehydrate from the persisted event log, then live-tail SSE with `?since=`.
3. Status chips map session statuses (Queued/Provisioning/Running/WaitingHuman/Completed/Cancelled/Failed) with WaitingHuman visually prominent — that's the "the agent asked you something" signal.
4. The jobs dashboard stays sessions-free (`includeSessions` remains opt-in / internal).

## Acceptance criteria

- A running TUI session appears on `/sessions` within seconds of creation; its detail page streams the same transcript the TUI shows, including tool activity.
- Ending a session from the web stops the TUI session (worker pushes and exits) and both surfaces show the terminal state.
- Creating a PR from the web yields the same result as `/pr` in the TUI and the PR link appears in both.

## Open questions

- Follow-up input from the web: it works mechanically (`POST /api/sessions/{id}/follow-up`), but two drivers (TUI + web) interleaving user messages needs at least a "sent from web" marker in the transcript. Include in v1 or defer?
- Should ended sessions link to their branch/PR diff view instead of a dead transcript?

## Related docs

- [remote-sessions.md](remote-sessions.md) — sessions/jobs split this makes visible
- [session-attach.md](session-attach.md) — shares the rehydrate-then-tail pattern
- [events-feed-ui.md](../events-feed-ui.md), [ui-navigation.md](../ui-navigation.md)
