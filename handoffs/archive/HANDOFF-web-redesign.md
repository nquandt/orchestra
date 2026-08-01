# HANDOFF — Web portal redesign

**To:** whoever picks up the front-end work
**Date:** 2026-08-01
**Spec of record:** [`spec/openspecs/web-redesign.md`](../spec/openspecs/web-redesign.md) — 🔵 Proposed.
Supersedes `web-ui-revamp.md`, now in [`spec/archive/`](../spec/archive/web-ui-revamp.md)
**Predecessors still live:** [`HANDOFF-local-stack.md`](HANDOFF-local-stack.md) ·
[`HANDOFF-access-control-phase7.md`](HANDOFF-access-control-phase7.md)
**State:** 27 commits on `main`, **none pushed**. Do not push — see §6.

> **This is a visual and structural redesign of `src/Orchestra.Web`. It is not an API change.**
> The owner's framing: *"mostly looking for a visual improvement more than a functional one."*
> Scope your judgement calls to that.

---

## 1. Start here

You can run the whole product on your machine in about ten minutes and see what you are redesigning.
**Do that before you write any code** — this UI expresses access-control rules that are easy to break
invisibly, and reading the components will not show you them.

```bash
cd C:/repos/orchestra
./dev.sh                              # ~10 min first time (SPA build); seconds after
bash scripts/verify-local-stack.sh    # expect 45 passed, 0 failed, 2 skipped
```

Then follow [`TESTING-LOCALLY.md`](../TESTING-LOCALLY.md) §4 end to end, with two browser profiles.
**You need `jq` on PATH** — the script now refuses to run without it rather than reporting false
failures, which is a lesson learned the hard way.

That walkthrough is also your acceptance test. When you are done redesigning, every step in it must
still hold, and **you must update its wording where the UI changed** — it names specific affordances
("Share", "read-only", the disabled composer's sentence, "not found"). A testing guide describing a UI
that no longer exists produces false bug reports, which is worse than having no guide.

---

## 2. What the front end is today

| Fact | Detail |
|---|---|
| Styling | **100% inline style objects.** `index.css` is 55 lines. The GitHub-dark palette (`#0d1117`, `#161b22`, `#30363d`, `#8b949e`, `#c9d1d9`, `#58a6ff`) is re-typed across ~15 files |
| Primitives | None. Buttons, selects, badges, tooltips restyled per call site. **No dialog exists** — hence `window.confirm()` for destructive actions and `alert()` for errors |
| Router | **TanStack Router 1.170 is already a dependency**, but uses the deprecated class API (`new RootRoute()`, `new Route()`) rather than `createRootRoute`/`createRoute` |
| Server state | Hand-rolled: `usePolling` + `useState`, several `.catch(() => undefined)`. **No TanStack Query** |
| Chat | Bespoke `TranscriptFeed` with per-role branching. `react-markdown` + `remark-gfm` present |
| Bundle | **803 kB / 225 kB gzip** — already over Vite's warning threshold, no code splitting |
| Tests | **None.** No vitest, no testing-library |
| Nav | Six flat tabs, **hidden on detail routes** by a regex. No breadcrumbs |

Pages: `Dashboard` (jobs), `SessionsPage`, `NewSessionPage`, `SessionView`, `JobView`, `TaskBoard`,
`ProjectsPage`, `ReposPage`, `EventsFeed`. Components: `TranscriptFeed`, `SessionStatus`,
`SessionSharing` (new).

---

## 3. Things that will bite you

These are the ones that cost real time, in rough order of how much.

- **The transcript's `log` role has no equivalent in assistant-ui.** `TranscriptMessage.role` is
  `user | assistant | tool | system | log`. The first three map; `log` is worker stdout, currently
  interleaved into the same list behind a "Worker logs" checkbox persisted in `localStorage`. Deciding
  where it goes (WQ-03) shapes your whole adapter, and the current interleaving is genuinely useful
  when an agent is stuck — "move it to a drawer" is a trade, not a free win.

- **Do not put the SSE stream into TanStack Query.** The transcript is *push*, via `RemoteSession`
  from `@orchestra/agent-client`, which owns its own state and replays the event log before resuming
  the stream. Query is for the *polled* metadata around it (session/job/list/repo endpoints). Mixing
  them means fighting two caches over one truth.

- **`usePolling` stops when the tab is hidden, and that is a cost control**, not an optimisation — read
  its doc comment. An idle background tab used to poll every 5s and hold Azure SQL open continuously.
  Whatever replaces it must keep the property; in Query terms set `refetchIntervalInBackground: false`
  **explicitly, with a comment**, so a later "keep it fresh" change cannot silently undo it.

- **`main.tsx` skips `MsalProvider` entirely under local-dev auth.** Anything in the new shell that
  calls `useMsal()` unconditionally will break the local stack — which is where you will be doing all
  your work. `UserInfo` in `App.tsx` is MSAL-only today, which is exactly why the header shows no
  identity and no sign-out locally. Fixing that is a genuine win and is yours to take.

- **`localDevAuthHeaders()` must keep reaching two places**: `apiFetch` in `services/api.ts`, and the
  `headers` option passed to `createRemoteSession` in `SessionView`. Drop the second and the transcript
  silently stops loading locally while everything else keeps working.

- **404 must never render as "no permission".** ADR-18 decision 4 makes the 404/403 split load-bearing:
  404 means "not readable, and we decline to say whether it exists". `services/api.ts` has a typed
  `ApiError` with `isNotFound`/`isForbidden` — use it. Telling a user that something they cannot see
  nevertheless exists re-leaks exactly what the server worked to hide.

- **Session controls are gated on `session.access`** (`read | steer | own`), and `canSteer()`/`isOwner()`
  in `services/api.ts` are the helpers. A viewer must not be offered Share, Create PR, End session, Add
  repo, or an enabled composer. The server refuses all of them anyway, so this is about not showing
  buttons that can only fail — but it is easy to lose in a rewrite and nothing will fail loudly.

- **Sharing and visibility are creator-only, deliberately.** A team admin cannot share your session
  (ADR-18, rejected alternatives). Do not "improve" this into an admin capability.

- **The bundle is already over threshold** and you are adding Tailwind, Radix and assistant-ui.
  Route-level code splitting should land with the redesign, not after (WQ-07).

- **`spec/ui-navigation.md` documents the route table as it is.** If you change routes, it changes
  with them. Same standing rule as every other spec here: match reality or move to `spec/archive/`.

---

## 4. What is deliberately not yours

- **The API.** `api-types.ts` is generated from the API build (ADR-14) and is an input. If you truly
  need a new field, that is a separate change with `scripts/generate-api-types.sh` and a check that the
  field actually appears.
- **The transcript transport.** `RemoteSession` is shared with the TUI.
- **The local-dev auth seam's security properties.** Give it a real sign-in/sign-out UI if you like;
  `LocalDevAuthGate` still decides, and it must stay unreachable in a deployment.
- **Phase 8's missing surfaces** — teams, grants, audit, agent administration — unless WQ-04 is
  answered "build them". Leave them obvious homes in the navigation either way.

---

## 5. Open questions to settle early

Full list in the spec. The three that block work:

- **WQ-01 / WQ-02 — the styling stack.** The spec recommends Tailwind v4 + Radix Primitives wrapped
  shadcn-style, for one concrete reason: assistant-ui and shadcn both ship Tailwind components, so
  anything else means restyling what they give you free. Radix *Themes* is faster to a polished look
  but fits Tailwind less naturally. Decide before writing components, not after.
- **WQ-03 — where worker logs go.** Shapes the assistant-ui adapter. See §3.
- **WQ-06 — do web tests arrive with this?** There are none today. A redesign is the cheapest moment
  to add them and the most dangerous moment not to, but it widens scope. The owner scoped this as
  visual; if you skip tests, say so out loud rather than silently.

---

## 6. Ground rules

- **Commit with `--no-gpg-sign`** — GPG hangs in this repo.
- **Do not push.** 27 commits are unpushed deliberately: pushing `main` auto-deploys, and deploying
  requires dropping the cloud database first ([`HANDOFF.md`](../HANDOFF.md) §4). That is the owner's
  decision, not an agent's.
- Suites: `bun run typecheck` **and** `bun run bundle` in `src/Orchestra.Web` — the bundle step catches
  browser-bundle breakage the typecheck misses. `bash scripts/typecheck-ts.sh` for all packages.
  `dotnet test tests/Orchestra.Shared.Tests` should stay at **226/226** (you should not be touching it).
- `bash scripts/verify-local-stack.sh` must stay at **45/0/2**. It is API-level, so a UI change that
  breaks it means something structural broke.
- **Specs must match reality or move to `spec/archive/`.** Applies to `ui-navigation.md`,
  `web-portal-agent.md`, and `TESTING-LOCALLY.md`.

### One caution about this particular job

A reskin is the easiest place in this codebase to break something silently. Five bugs in the last two
work sessions were found by *running* the system, and none by reading it; two of them were controls
that failed open, which look exactly like working code. The access-control affordances in §3 are the
same shape — if you remove the `access` gate on a button, nothing errors, no test fails, and the UI
just quietly offers actions that 403. **Drive `TESTING-LOCALLY.md` §4 with two identities before you
call it done.**
