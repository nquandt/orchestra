# HANDOFF — Remote Sessions (2026-07-13)

Context for the next agent picking up Orchestra. This session designed, built,
shipped, and verified **remote sessions v1** (`orca agent tui --remote`), then
specced the follow-on work. Read this alongside
[spec/openspecs/remote-sessions.md](spec/openspecs/remote-sessions.md).

## What shipped (all on `main`, deployed, verified end-to-end)

An interactive TUI session whose agent loop runs on an ACA sandbox. Verified
against the live deployment: session created, sandbox booted in ~7s, branch
created from trunk and pushed, agent answered a follow-up, clean shutdown.

Core model — **sessions are not jobs**:
- Jobs = autonomous runs. Sessions = a developer's live agent loop.
- Sessions have their own API: `POST/GET /api/sessions`, `/{id}/events` (SSE),
  `/{id}/follow-up`, `DELETE /{id}` (end), `/{id}/pr`. `POST /api/jobs` rejects
  session creation; job listings exclude sessions.
- Storage is shared (Jobs row + `SessionKind='remote'`, migration 011) — an
  implementation detail behind `SessionEndpoints.cs`. Dedicated table deferred
  to attach/fork.

Execution model — **branch-mediated, origin-only**:
- The local CLI is read-only: preflight (`Cli/src/lib/remote-preflight.ts`)
  only *names* the branch (`--remote [branch]`, current branch, or generated
  `remote/<timestamp>`) and warns about local state; it never pushes/checkouts.
- The **sandbox bootstrap** owns git (`Worker/src/bootstrap/repo.ts`): one
  `ls-remote --symref` learns trunk + branch existence; existing branch →
  full-history clone; missing → clone trunk, `checkout -B`, push immediately.
- Worker commits+pushes at every turn boundary (existing `onAgentEnd` path);
  before each turn `RemoteSyncFollowUpSource` (`Worker/src/remote-sync.ts`)
  fetches/merges human pushes and prepends a `[[remote-sync]]` directive.
  Conflicts are left staged for the *agent* to resolve.
- No auto-PR for sessions (`JobLifecycle.ShouldAutoCreatePullRequest` gate);
  `/pr` in the TUI creates it, retargeting feature branch → trunk.

Client/TUI:
- `RemoteSession` (`AgentClient/src/remote/remote-session.ts`): lazy creation
  (empty prompt OK — worker waits for first follow-up), SSE with `?since=`
  reconnect, `connectionPhase` (unstarted→creating→provisioning→connected→ended)
  driving the TUI spinner panel, queued follow-ups during create, drops
  out-of-order `message_update` after `message_end` (see gotchas).
- TUI: phase panel, `/pr`, local-only commands gated, preflight errors render
  *inside* the TUI (`PreflightErrorScreen`), debug trace at
  `~/.orca/remote-tui.log` (truncated per session; path shown in header).
- `orca config` / `orca login` persist the API URL to `~/.orca/config.json`;
  resolution: `--api-url` → `ORCA_API_URL` → config.json → cached token URL →
  localhost. Launchers no longer default `ORCA_API_URL`.

## Hard-won gotchas (do not relearn these)

1. **bunli runs `render()` only in interactive terminals** — the `handler` is
   the non-TTY path. Never print-and-exit for TUI-command errors; render a
   screen. (Was the original "blank screen" bug.)
2. **MSYS `ln -s` on Windows creates reparse points Bun can't read** (EACCES,
   or silent fallback to stale `node_modules/.bun` copies — the infamous
   `session.start is not a function`). `scripts/link-workspace-packages.sh`
   now uses `mklink /J`; keep it that way.
3. **Deploy path filters are additive now** (`.github/workflows/deploy-azure.yml`):
   worker-path pushes deploy all images. The old either/or silently skipped the
   API image when a commit touched both — the API served stale endpoints while
   the deploy reported success. Check the *live revision image tag*
   (`az containerapp revision list`) when "deployed but old behavior" appears.
4. **Service Bus → Processor → SQL does not preserve event order.** A
   `message_update` can persist after its `message_end`. Client-side guard in
   `RemoteSession.handleSseEvent`; reducer treats `message_end` text as
   authoritative. Any new event consumer must tolerate reordering.
5. **The sandbox data-plane role** (`Container Apps SandboxGroup Data Owner`)
   is per-principal *and per-sandbox-group instance* — recreating the group
   drops it. The deploy SP, API MI, and Processor MI each need it. `step_roles`
   is skipped in CI (assigned out-of-band).
6. **`orca agent --remote` normalizes to `agent tui --remote`**
   (`lib/agent-argv.ts`); `--remote <branch>` takes the branch as a positional
   (bunli boolean flags don't consume values).

## Environment facts

- Deployed API: `https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io`
  (RG `rg-orchestra-v2`, sandbox group `orchestra-sandbox-group`).
- GH Actions SP `orchestra-github-actions`: appId `25e03977-…`, objectId
  `3e1f3e9a-…` — has the sandbox data-plane role.
- `~/.orca/config.json` on this machine points at the deployed API.
- Debugging a failed connect: read `~/.orca/remote-tui.log` (every API call
  with status, token presence, SSE lifecycle, phase transitions), then the
  session's event log via `GET /api/jobs/{id}/event-log`.

## Next steps (specced, not started)

1. **[session-attach.md](spec/openspecs/session-attach.md)** — detach becomes
   the default on TUI exit (explicit `/end` cancels); `--attach` reconnects
   with transcript rehydration (event-log replay → reducer → SSE `?since=`);
   `orca session list`. Include the first real exercise of the collaboration
   loop (pull session branch → push edit → `[[remote-sync]]` next turn) —
   designed and unit-tested, never yet driven against the deployment.
2. **[sessions-web-ui.md](spec/openspecs/sessions-web-ui.md)** — `/sessions`
   list + live transcript detail via the shared event-reducer (doubles as the
   `JobView` reducer migration flagged in agent-clients.md).
3. Deferred beyond those: fork, parked sandboxes (cost), SSE heartbeat for
   long idle waits, `orca config` growing more keys.

## Working agreements observed this session

- Commit with `--no-gpg-sign` (GPG hangs on this machine).
- Every push to `main` auto-deploys; watch `gh run list --workflow
  deploy-azure.yml` and verify the live revision when it matters.
- Specs must match reality or move to `spec/archive/` — remote-sessions.md is
  marked Implemented and its decisions log records every mid-flight pivot
  (origin-only branch prep, sessions-not-jobs, detach-by-default pending).
- Test suites: `bun test` in Worker / AgentClient / Cli / Harness;
  `dotnet test tests/Orchestra.Shared.Tests`; TUI changes verified headlessly
  via `@opentui/react/test-utils` or a fake-TTY run of the real entrypoint.
