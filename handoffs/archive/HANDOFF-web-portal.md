# HANDOFF — Web portal agent W1–W5 shipped (2026-07-15)

> **Not the current handoff.** [`HANDOFF.md`](../../HANDOFF.md) is the front door and the state-of-the-system
> document. This file stays authoritative for the web portal workstream, and its environment facts,
> working agreements, and gotchas 11–15 are still true and still referenced elsewhere.

The full web portal agent experience
([spec/openspecs/web-portal-agent.md](../../spec/openspecs/web-portal-agent.md)) is
implemented, deployed, and verified live. The browser is now a first-class
driver of interactive sessions alongside the TUI, including create-from-web,
repo-less chat sessions, multi-repo sessions, and mid-session repo add.

## What shipped (commits ab15b74 → 31e7141, all deployed + verified)

- **W1 sessions UI** — `/sessions` list + `/sessions/{id}` detail; the detail
  page attaches via the shared `RemoteSession` client (event-log rehydrate →
  live SSE), renders through the new `TranscriptFeed`, and drives the session
  (follow-up, Create PR, End). Closing the page detaches.
- **W2 chat quality** — assistant markdown via `react-markdown`+`remark-gfm`;
  follow-up **origin** end-to-end (`FollowUpMessage {text, origin}` through the
  harness `FollowUpSource` → worker queue/SB command → `user.message` event →
  reducer → `TranscriptMessage.origin`); web sends `origin=web`, TUI `origin=tui`.
  **JobView migrated** off `assembleMessages` to the shared `useJobTranscript`
  hook (mapping + reducer + late-delta drop + dedupe), rendering via
  `TranscriptFeed`. Legacy HITL dialogs / steer-vs-follow-up stay in JobView.
- **W3 create-from-web + repo-less** — `/sessions/new` (project pre-fills repos
  and model; registry repo checkboxes or none; branch auto-name; opening
  prompt). `CreateSessionRequest.RepoIds` resolves registry repos server-side;
  `RepoUrl` kept for CLI back-compat. No repo = repo-less chat session (no
  clone, git protocol off, `/pr` → 400).
- **W4 multi-repo sessions** — `RepoIds` (N repos) → denormalized
  `Job.ReposJson` snapshot (migration **013**); one shared work branch, one
  credential per session (v1). Sandbox services emit `ORCHESTRA_REPOS`; worker
  `prepareRepoAt()` clones each into `/sandbox/repos/<name>`; git-handoff pushes
  each changed repo (events tagged `repo`); remote-sync fetches/merges every
  repo; harness prompt gains a multi-repo directive; **one PR per changed repo**
  (`TryCreateForReposAsync`, urls persisted per-repo). `SessionResponse.repos[]`;
  Web shows per-repo PR links + multi-select create.
- **W5 mid-session repo add** — `POST /api/sessions/{id}/repos` (registry-only,
  same-credential constraint) appends to the snapshot and sends an `add_repo`
  SB command; converting a single-repo session seeds the original as the primary
  manifest entry. Worker `add-repo.ts` clones on command, appends to the **live**
  `ctx.cfg.repos`, and queues a `[[repo-added]]` directive consumed on the next
  follow-up (via `RemoteSyncFollowUpSource`). Web: `+ Add repo` picker.

Verified live (headless scripts driving the real `RemoteSession`, inspecting the
event log): W1 attach/detach/rehydrate; W2 origin + markdown; W3 repo-less (no
git events, PR 400); **W4** two-repo session pushed both repos, per-repo
`git.branch-pushed`; **W5** single→multi conversion, `session.repo-added`,
`[[repo-added]]` reached the agent prompt. All test branches were cleaned up; no
PRs left on real repos.

## Gotchas (add to the running list)

11. **API image SPA build stage needs sources for every workspace package Web's
    import graph touches** — add a `COPY` to `src/Orchestra.Api/Dockerfile` when
    Web gains a new workspace import (package.json stubs give TS2307 in Docker).
12. **Web must import `@orchestra/agent-client/remote` only** — never the main
    entry (pulls harness → agent → Node APIs).
13. **`add_repo` must NOT wake the idle waiter** — an empty follow-up wake ends
    the session. The clone happens on command; the directive is delivered on the
    next real follow-up.
14. **Repo-less / single-repo-registry sessions**: `ORCHESTRA_REPOS` is only
    emitted for `>1` repos, so a 1-entry registry session takes the exact legacy
    single-repo path (`REPO_URL`). Multi-repo layout activates only at N≥2.
15. **Guard `ctx.cfg.repos` / `ctx.pendingDirectives`** — worker unit tests build
    partial ctxs; use `?? []` / `?.`.

## Environment facts (unchanged)

- Deployed API/SPA: `https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io`
  (RG `rg-orchestra-v2`). `~/.orca/config.json` points at it.
- Two registry repos share the "Personal GitHub" credential (`nquandt/orchestra`,
  `nquandt/dotnet-nothing-to-something`) — handy for multi-repo tests.

## Next steps

1. **Agent-side `add_repo` tool** (the one deferred W5 item): a harness tool that
   lists the registry and requests an add, gated by a project/session
   `allowAgentRepoAdd` flag (default off; on for scratch sessions). Rides the
   existing `addRepoToSession` worker path — additive.
2. **Multi-repo hardening** (projects-and-repos Phase C is now largely built for
   sessions): exercise real cross-repo work; per-URL credential helper to lift
   the one-credential-per-session constraint; multi-repo *jobs* (autonomous) if
   wanted (the worker/PR plumbing already supports the manifest).
3. **Notifications** (WaitingHuman → browser/push) and **file explorer / diff
   review** — the future-work sections in web-portal-agent.md.

## Working agreements observed

- Commit `--no-gpg-sign` (GPG hangs). Every push to `main` auto-deploys
  (`gh run list --workflow deploy-azure.yml`); spec-only pushes don't (paths
  filter `src/**`).
- Test suites: `bun test` in Worker / AgentClient / Cli / Harness;
  `dotnet test tests/Orchestra.Shared.Tests`; `bun run typecheck` + `bun run
  bundle` in Web (bundle catches browser-bundle breakage).
