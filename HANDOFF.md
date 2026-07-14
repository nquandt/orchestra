# HANDOFF — Session Attach shipped (2026-07-14)

Context for the next agent. This session implemented, deployed, and verified
**session attach/detach** (spec/openspecs/session-attach.md, now marked
Implemented) — step 1 of the previous handoff's next-steps. Read this alongside
the prior remote-sessions context in
[spec/openspecs/remote-sessions.md](spec/openspecs/remote-sessions.md).

## What shipped (commit 9b653a5, deployed + verified end-to-end)

- **Detach by default.** `/exit` and Ctrl+C in a remote TUI dispose the client
  without cancelling the session; a reattach hint (ids + commands) prints after
  the TUI exits. New `/end` slash command performs cancel + exit. Local
  sessions keep abort-on-exit.
- **`orca agent tui --attach <id>`** — reconnects with full transcript
  rehydration: `GET /api/sessions/{id}` (status) → `GET …/event-log` (new
  sessions-scoped endpoint) → replay through the same reordering-tolerant path
  as live SSE (`RemoteSession.applyEventRecord`) → live SSE with
  `?since=<last replayed id>`. Attaching to a terminal session renders history
  and shows "ended" without opening SSE. Needs no local git state at all.
- **`orca session list [--all] / show <id> / end <id>`** — new CLI group
  (`Cli/src/commands/session.ts`); `--all` includes ended sessions.

Verified live against the deployment (headless script driving the real
`RemoteSession`): create → first reply → dispose-without-abort → attach
(transcript rehydrated, 26 events) → follow-up answered → second detach →
second attach → benign follow-up answered → `abort()` → status `Cancelled`,
gone from `orca session list`.

## New gotchas (beyond the six in the previous handoff — still all valid)

The previous handoff's gotchas (bunli render-only TTY path, MSYS symlinks →
`mklink /J`, additive deploy path filters, Service Bus event reordering,
sandbox data-plane role per group instance, `--remote` argv normalization)
remain true. Additions:

7. **SSE with no `?since=` starts at the *latest* event** (server-side design)
   — attach without event-log replay silently shows an empty transcript. Any
   new consumer must replay history first, then resume with `since`.
8. **Event-log entries need the same type-injection as SSE frames**: persisted
   `Data` may lack `"type"`; merge `eventType` in
   (`parseEventLogEntry` mirrors `StreamJobEventsAsync`). The stored log also
   contains out-of-order `message_update` after `message_end` — replay must
   apply the same late-delta drop.
9. **Azure OpenAI content filter can reject imperative test prompts** ("Reply
   with exactly X. Do not use any tools." → jailbreak detection, worker turn
   ends `needsHuman` with a 400). The session survives; a rephrased follow-up
   recovers it. Don't burn time debugging the transport when a turn silently
   yields no reply — check `orca job events <id>` for `agent_log`/`agent_end`
   with `content_filter`.
10. **`DELETE /api/sessions/{id}` is async**: status flips Paused → Cancelled
    a few seconds later when the worker exits. Don't assert terminal status
    immediately after ending.

## Environment facts (unchanged)

- Deployed API: `https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io`
  (RG `rg-orchestra-v2`, sandbox group `orchestra-sandbox-group`).
- `~/.orca/config.json` on this machine points at the deployed API.
- Debug a failed connect via `~/.orca/remote-tui.log`, then
  `orca job events <id>` / `GET /api/jobs/{id}/event-log`.
- Note: one stray session `d4e26c69e3ba` (Paused, branch
  `remote/20260713-211616`) predates this work and was deliberately left
  alone — end it with `orca session end d4e26c69e3ba` if the owner confirms.

## Next steps

1. **[sessions-web-ui.md](spec/openspecs/sessions-web-ui.md)** (specced, not
   started) — `/sessions` list + live transcript detail in Orchestra.Web via
   the shared event-reducer; doubles as the `JobView` reducer migration
   flagged in agent-clients.md.
2. **Deferred remnants of session-attach** (see its Implementation notes):
   interactive session picker for `--attach` with no id; `/sessions` inside
   the TUI; surfacing the idle-timeout deadline in the API/TUI; multi-client
   attach warning. Also still unexercised live: the collaboration loop (human
   pushes to the session branch → `[[remote-sync]]` next turn).
3. Deferred from remote-sessions v1: fork, parked sandboxes (cost), SSE
   heartbeat for long idle waits.

## Working agreements observed

- Commit with `--no-gpg-sign` (GPG hangs on this machine).
- Every push to `main` auto-deploys; `gh run list --workflow deploy-azure.yml`.
- Specs must match reality — session-attach.md carries Implementation notes
  recording what was deferred.
- Test suites: `bun test` in Worker / AgentClient / Cli / Harness;
  `dotnet test tests/Orchestra.Shared.Tests`; `bun run typecheck` in touched
  TS packages.
