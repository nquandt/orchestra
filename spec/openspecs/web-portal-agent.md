# OpenSpec: Web Portal Agent — browser-based interactive sessions

**Status:** Phases W1–W5 implemented (2026-07-14). W1 sessions list/detail + attach;
W2 markdown chat + follow-up origin + JobView reducer migration; W3 create-from-web +
repo-less sessions; W4 multi-repo sessions (denormalized repo snapshot, per-repo
branch/commit/push, one PR per changed repo, agent manifest directive); W5 mid-session
repo add (UI + `add_repo` command; agent-side `add_repo` tool still deferred — see notes).
**Owner:** Orchestra web / agent clients
**Date:** 2026-07-14

## Summary

Make the browser a first-class *driver* of interactive agent sessions — not just an
observer. A user opens the web portal, picks a project (or one/more repos, or no repo
at all), and starts a session: a chat conversation with an agent running on a cloud
sandbox, with the same interaction model as `orca agent tui --remote` (follow-ups,
NEEDS_HUMAN answers, `/pr`, end/detach).

This is the third client on the substrate we already built: sessions API
(`/api/sessions`), the Worker interactive profile, `@orchestra/agent-client`'s
`createRemoteSession` + event-reducer, and the rehydrate-then-tail attach pattern
(spec/openspecs/session-attach.md). The web portal *is* an attach client — the TUI and
the browser are peers over the same session.

Extends and absorbs [sessions-web-ui.md](sessions-web-ui.md): that spec's read-only
Sessions list/detail is Phase 1 here; its non-goals ("no web chat client", "no session
creation from the web") are exactly what this spec adds.

## Relationship to jobs (unchanged stance)

Jobs stay autonomous; sessions stay interactive. The portal adds a *creation and
interaction surface* for sessions, nothing about the jobs worker changes. The jobs
dashboard remains sessions-free.

## Problem

- Remote sessions exist but can only be created from a developer's terminal on a
  checked-out repo. There is no way to start or drive one from a browser (laptop away,
  phone, teammate's machine).
- Session creation is coupled to a repo + branch. Two useful shapes are impossible:
  **multi-repo sessions** (the projects-and-repos spec's repo sets exist, but
  `POST /api/sessions` takes a single `RepoUrl`) and **repo-less sessions** (a plain
  chat agent with tools but no checkout — the "just talk to an agent" mode of other
  chat products).
- Web has no chat rendering. `JobView` still uses parallel `assembleMessages` logic
  (flagged for reducer migration in agent-clients.md) and renders plain text; a real
  conversation surface needs markdown, streaming, tool blocks, and input affordances
  we shouldn't build from scratch.

## Goals

1. **Sessions in the web UI** (Phase 1 = sessions-web-ui.md): `/sessions` list +
   detail with live transcript via the shared event-reducer; End / Create-PR actions.
2. **Chat interaction from the web**: follow-up input, NEEDS_HUMAN answering, status
   ("agent is working / waiting for you"), markdown-rendered assistant messages,
   collapsible tool-call blocks — quality on par with mainstream chat agents.
3. **Session creation from the web**: pick a project (defaults flow from its repo set,
   model, mode) or pick repos directly from the registry; name/auto-generate the
   session branch; optional opening prompt (empty = lazy session, same as TUI).
4. **Repo flexibility**: 0 repos (pure chat agent), 1 repo (today's path), N repos
   (rides projects-and-repos Phase C semantics).
5. **Multi-client by construction**: TUI `--attach` and the web detail page are the
   same session; messages sent from either appear in both (with an origin marker).

## Non-goals (v1)

- File explorer / file viewer / diff review in the browser (future, see below).
- (moved into scope as Phase W5 — see "Mid-session repo add" below.)
- Notifications (push/toast "agent is waiting") — design notes below, not built now.
- Replacing the TUI. Local sessions stay terminal-only.
- Mobile-native (Tauri) clients — they inherit `@orchestra/agent-client/remote` later.

## Design

### Client architecture: reuse `@orchestra/agent-client/remote`

The web portal imports `createRemoteSession` from `@orchestra/agent-client/remote`
(the Tauri-safe subpath — no harness/Foundry import chain, so it bundles cleanly for
the browser; verify no Node-only deps leak in, e.g. `fetch`/`EventSource` usage must
be browser-compatible — the SSE consumer today may use Node APIs and need an injectable
transport). One session object per open detail page:

- **Create**: `POST /api/sessions` → RemoteSession
- **Attach**: `GET /api/sessions/{id}` → `GET …/event-log` replay through
  `applyEventRecord` → SSE with `?since=` (identical to TUI attach; gotchas 7–8 in
  HANDOFF apply: always replay first, inject `type` from `eventType`, drop late deltas)
- **Interact**: `submitFollowUp()` / `abort()` / `createPullRequest()`

No event-assembly logic in Web. This also completes the `JobView` reducer migration
flagged in agent-clients.md — jobs and sessions render transcripts through one reducer.

### Chat UI: adopt a component library, don't hand-roll

Recommendation: **[assistant-ui](https://github.com/assistant-ui/assistant-ui)**
(`@assistant-ui/react`) with a **custom runtime adapter** bridging our
`TranscriptState`/`RemoteSession` to its thread model. Rationale:

- We already own transport, state, and agent semantics — we need the *thin UI layer*
  (streaming bubbles, markdown + code highlighting, auto-scroll, tool-call blocks,
  composer, a11y), which is exactly assistant-ui's composable-primitives sweet spot
  for brownfield apps.
- CopilotKit is a full agentic framework (state sync, AG-UI protocol, backend
  runtime) — it would compete with our substrate rather than sit on it. The Vercel AI
  SDK's value is provider abstraction + `useChat` transport, which we don't need
  (our transport is the sessions API). Revisit AG-UI only if we later want
  third-party frontends to consume Orchestra sessions.
- Fallback if the runtime-adapter impedance is bad in a spike: keep our reducer and
  use only presentational pieces (markdown renderer, code blocks) — e.g.
  `react-markdown` + `shiki` — with our own thread layout. Decide via a 1-day spike
  in Phase 2.

Mapping sketch: `TranscriptState.messages` → assistant-ui `ExternalStoreRuntime`
(messages, `isRunning` from harness status, `onNew` → `submitFollowUp`). Tool blocks
render as collapsible cards; `needs_human` renders as a highlighted prompt above the
composer.

### Session creation from the web

New page `/sessions/new` (and a "New session" button on `/sessions`):

1. **Scope picker** — one of:
   - *Project*: dropdown from `/api/projects`; repo set, default model/mode pre-fill
     (repos individually de-selectable).
   - *Repos*: multi-select from `/api/repos` registry.
   - *No repo*: plain agent chat.
2. **Branch**: auto-generated `remote/<timestamp>` default, editable; trunk names
   rejected (server already enforces). For multi-repo, one branch name across all
   repos (projects-and-repos rule). Hidden for no-repo sessions.
3. **Model** override, optional **title**, optional **opening prompt** (empty = lazy
   session; the first chat message becomes the opening follow-up).
4. Create → navigate to `/sessions/{id}`, which shows provisioning status until the
   first events arrive.

Key difference from TUI creation: there is no local checkout, so the CLI's preflight
warnings (dirty tree, unpushed commits) don't apply. The web flow is registry-driven:
branch either exists on origin (worker clones it) or is created from the trunk by the
worker bootstrap — semantics already shipped in remote-sessions.md req. 2.

### API changes

`CreateSessionRequest` today: `{ RepoUrl, Branch, Prompt?, Title?, Model?, ProjectId?,
CredentialName? }`. Evolve to registry-first, mirroring the Job.Repos snapshot design:

```
CreateSessionRequest {
  ProjectId?      // defaults source
  RepoIds?        // registry ids; overrides/subsets project repo set; [] = repo-less
  Branch?         // required iff >=1 repo; same name across repos
  Prompt?, Title?, Model?
}
// RepoUrl/CredentialName kept accepted during migration (CLI still sends them;
// server resolves a RepoUrl to a registry entry or an inline snapshot).
```

Session rows adopt the same denormalized `Repos` list as jobs (projects-and-repos
Phase C) — sessions should ride that migration rather than fork it. **Suggested
ordering: implement Phase C's worker manifest/clone loop first (or together with
this), since both multi-repo jobs and multi-repo sessions consume it.**

Also new: `GET /api/sessions/{id}` responses gain `repos` (name/branch/prUrl per
repo) so the UI can label multi-repo sessions; follow-up requests gain an optional
`origin` (`"web" | "tui"`) surfaced in the transcript so interleaved multi-client
input is attributable.

### Repo-less sessions (worker profile)

New worker capability, small but explicit:

- Sandbox provisions with no clone; cwd is an empty scratch workspace (agent can
  still write files there — they're ephemeral).
- Turn-boundary git protocol disabled; no branch, no `/pr` (API returns 400 with a
  clear message); remote-sync fetch skipped.
- Harness prompt directives drop the repo section and state the workspace is
  ephemeral/non-persisted.
- Everything else identical: interactive mode, long idle timeout, event persistence,
  attach/detach.

This is the cheapest slice of "chat agent in the portal" and a good early deliverable
— it exercises the whole web chat path with zero git complexity.

### Multi-repo sessions

Defer semantics entirely to projects-and-repos.md Phase C (checkout layout,
per-repo commit/push at turn boundaries, per-repo PRs, prompt manifest). Session
deltas only:

- Branch = the session branch (already stated in Phase C), same name in every repo.
- `/pr` (TUI) and Create PR (web) create one PR per changed repo; `SessionResponse`
  returns the list; both UIs show all links.
- Pre-turn fetch + remote-sync hint loops all repos.

### Mid-session repo add (user- and agent-initiated)

Repos stop being a create-time snapshot: the worker's repo manifest becomes a **live
document**, mutable between turns. Nothing architectural blocks this — the pieces are:

- **Command:** `add_repo { repoId }` on the existing job-commands channel (which
  already carries `follow_up`/`cancel`). Applied at the next turn boundary: worker
  clones into `/sandbox/repos/<name>`, creates/pushes the session branch on it,
  appends to the manifest, emits `session.repo-added`.
- **Live manifest:** the turn-boundary commit/push/fetch loop (projects-and-repos
  Phase C) iterates the current manifest, not the bootstrap env. Session rows'
  `Repos` list is updated so attach/rehydrate and the UI stay truthful.
- **Prompt:** the next turn gets an injected directive ("repo `<name>` was added at
  `<dir>`: <description>"), same mechanism as the `[[remote-sync]]` hint; the repos
  section of prompt-directives re-renders from the live manifest.
- **Credential constraint (the one real limit, v1):** sandbox PATs are injected at
  provision time. Adds are limited to registry repos satisfiable by credentials
  already present in the sandbox; the API rejects others with a clear error. Lifted
  later by the URL-keyed credential helper (projects-and-repos open issue) or
  worker-side credential refresh over the command channel.

Two entry points, one mechanism:

1. **User (web UI):** `POST /api/sessions/{id}/repos { repoId }` + a registry picker
   on the session detail page. Always available to the human (subject to the
   credential constraint). TUI can follow with `/addrepo <name>`.
2. **Agent (self-ingest):** a harness tool `add_repo(name)` that lists/chooses from
   the **registry only** — never raw URLs; the agent can only pull code that's
   already registered, described, and credentialed. Gated by a policy flag
   `allowAgentRepoAdd`: project-level default (off for normal projects), per-session
   override at create time (on for scratch/repo-less brainstorm sessions). The tool
   surfaces registry name+description so the agent can discover what exists
   (`orca repos list` equivalent — this *is* the "registry access for agents" item
   from projects-and-repos.md, landing session-first).

Repo *removal* mid-session is deliberately out of scope (checkout teardown +
in-flight-change questions; no motivating use case yet).

### Multi-client sessions

Attach already tolerates it; make it deliberate:

- Transcript marks user messages with origin (web/tui) once `origin` lands.
- The session detail page shows "also attached: TUI" is **not** attempted in v1
  (server doesn't track attached clients); revisit with notifications.
- The existing multi-client-attach warning deferred from session-attach.md stays
  deferred.

## Follow-ups (post-W5)

- **UI revamp** → [web-redesign.md](web-redesign.md): the sessions UI reused
  the Jobs view styling; move to a shadcn "New York"/zinc component system,
  simpler chat layout, richer markdown, inline file previews. *(Was
  `web-ui-revamp.md`, superseded 2026-08-01 and now in [`../archive/`](../archive/web-ui-revamp.md);
  the successor also covers navigation, TanStack Query, and assistant-ui.)*
- **Interactive message handling (shipped 2026-07-15):** the web composer now
  echoes the user's message immediately and serializes follow-up delivery so
  messages reach the worker in send order (`RemoteSession` optimistic echo +
  ordered `sendChain` + worker-echo dedup). Deeper strict-ordering guarantees
  (Service Bus message sessions / sequence numbers, drop-if-stale) remain a
  future hardening if reordering is observed under load.

## Future work (noted now so nothing precludes it)

- **File explorer / viewer / diff review.** The browser client of a remote sandbox
  needs to see files and review changes without pulling the branch. Likely shape:
  worker-served read-only file API over the job command channel (list/read within the
  workspace), plus a diff view rendered from `git diff` at turn boundaries — the
  per-turn commits mean "diff vs. session start" and "diff this turn" are cheap
  server-side. Keep the event/command channel generic enough to carry
  request/response pairs (it already carries follow_up/cancel).
- **Notifications.** "Agent is waiting for you" / "turn completed" as browser
  notifications + a portal-wide badge; later push (email/Teams/webhook). Data source
  exists (status transitions to WaitingHuman/Paused in the event stream); needs a
  user-scoped subscription model — deliberately not designed here.
- **Generative UI / richer tool rendering** (e.g. AG-UI interop) if third-party or
  embedded frontends ever matter.

## Implementation notes (2026-07-14/15)

All five phases shipped and were verified live against the deployment
(`api.whitesand-…`). Verification drove the real `RemoteSession` client and
inspected the persisted event log:

- **W1** — create → reply → `GET /api/sessions` → detach → re-attach (rehydrate)
  → follow-up → end (Cancelled).
- **W2** — markdown rendering; follow-up `origin` (web/tui) end-to-end
  (`FollowUpMessage {text, origin}` through the harness loop → `user.message`
  event → reducer → `TranscriptMessage.origin`); JobView migrated to the shared
  `useJobTranscript` pipeline.
- **W3** — repo-less session: no clone, no git events, `/pr` → 400,
  `origin=web` on persisted `user.message`.
- **W4** — two-repo session pushed both repos on the shared branch with per-repo
  `git.branch-pushed` events; one PR per changed repo.
- **W5** — single-repo session converted to multi-repo mid-flight; worker
  emitted `session.repo-added` and the `[[repo-added]]` directive reached the
  agent's next-turn prompt.

**Still deferred (only agent-facing item):** the agent-side `add_repo` *tool*
(self-ingest behind `allowAgentRepoAdd`). The human-facing path (UI/API/worker
`add_repo` command + live manifest) is complete; the remaining piece is a
harness tool + project/session policy flag that lets the *agent* choose to pull
a registry repo. It rides the same `addRepoToSession` worker path, so it's
additive.

## Phasing

1. **Phase W1 — Sessions observability** (= sessions-web-ui.md, unblocked today):
   `/sessions` list + detail, reducer-based transcript, End + Create PR. Includes the
   `JobView` reducer migration.
2. **Phase W2 — Web chat**: assistant-ui (or fallback) spike + adoption; follow-up
   input with origin marker; NEEDS_HUMAN affordance; markdown/tool rendering.
   Browser-compatibility pass on `@orchestra/agent-client/remote`.
3. **Phase W3 — Create from web, 0–1 repos**: `/sessions/new`; API `RepoIds`
   (registry-first) with back-compat `RepoUrl`; repo-less worker profile.
4. **Phase W4 — Multi-repo sessions**: after/with projects-and-repos Phase C;
   per-repo PR lists in both UIs.
5. **Phase W5 — Mid-session repo add**: `add_repo` command + live manifest + UI
   picker; then the agent-side `add_repo` tool behind `allowAgentRepoAdd`. Depends on
   W4's manifest loop (a repo-less or single-repo session that gains a repo *is* a
   multi-repo session).

Each phase ships independently and is verified against the deployed environment like
remote-sessions/session-attach were.

## Acceptance criteria (portal end-state)

- From the portal: pick a project, start a session, chat with streaming markdown
  responses and visible tool activity, answer a NEEDS_HUMAN question, create a PR,
  end the session — no terminal involved.
- Start a repo-less session and hold a plain conversation; no branch/PR affordances
  appear; `git`-protocol events are absent.
- A session started in the web can be attached from the TUI (`--attach`) and vice
  versa; messages from both appear in one transcript with origin markers.
- A multi-repo session commits to the same branch name in each changed repo and
  Create PR yields one linked PR per changed repo.

## Open questions

- assistant-ui `ExternalStoreRuntime` vs. presentational-only fallback — decide by
  spike (Phase W2).
- Does the web need `/`-style slash commands (e.g. `/pr`, `/model`) in the composer,
  or are buttons enough? Lean buttons; keep the command grammar TUI-only for now.
- Repo-less session cost policy: same idle timeout as repo sessions, or shorter
  (nothing to lose on reap since state is the event log only)?
- Where does auth land for follow-up origin attribution — MSAL identity is available
  in Web; do we record the user principal per message?

## Related docs

- [sessions-web-ui.md](sessions-web-ui.md) — absorbed as Phase W1
- [remote-sessions.md](remote-sessions.md), [session-attach.md](session-attach.md) — substrate
- [projects-and-repos.md](projects-and-repos.md) — repo registry + Phase C multi-repo semantics
- [agent-clients.md](../agent-clients.md) — client roadmap, reducer migration
- [ui-navigation.md](../ui-navigation.md) — routing conventions
