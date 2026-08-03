# OpenSpec: Web portal redesign — a design system, real navigation, and a first-class agent surface

**Status:** 🟢 Delivered (2026-08-01). All seven open questions are answered below.
**Owner:** Orchestra platform
**Date:** 2026-08-01
**Delivered handoff:** [`handoffs/HANDOFF-web-redesign-delivered.md`](../../handoffs/HANDOFF-web-redesign-delivered.md)
**Original brief:** [`handoffs/archive/HANDOFF-web-redesign.md`](../../handoffs/archive/HANDOFF-web-redesign.md)
**Supersedes:** `web-ui-revamp.md` (Proposed 2026-07-15, never started) — now in
[`spec/archive/`](../archive/). Its direction was right and is absorbed below; what changed is
scope. That spec explicitly said *"not a rewrite of routing or state management"*, and this one
**lifts that exclusion deliberately** at the owner's request: TanStack Query arrives, and the router
moves off its deprecated API. Everything else it asked for — shadcn on a zinc base, calmer chat,
syntax-highlighted code, collapsed tool affordances, inline file/diff previews — is carried forward
here rather than lost.

## Summary

The portal works. It is also 100% inline styles, a flat tab strip that disappears on the pages you
spend the most time on, and hand-rolled controls with `alert()` for errors and `window.confirm()` for
destructive actions. Access-control phases 1–6 and phase 8's session-sharing surface are now visible
in it, which makes this the right moment to fix the shell rather than keep adding rooms to it.

This is a **visual and structural** redesign of `src/Orchestra.Web`, explicitly not an API change. The
goal is a portal that looks and feels like a product: a design system with tokens and primitives,
navigation that exists on every route, and an agent transcript that reads like a modern chat surface
rather than a styled list.

## Problem

### There is no design system, only repetition

Every component re-derives the same palette inline — `#0d1117`, `#161b22`, `#30363d`, `#8b949e`,
`#c9d1d9`, `#58a6ff` appear across ~15 files with no shared source. `index.css` is 55 lines. A visual
change today means editing every component that happens to draw the thing you are changing, and
missing one is invisible until someone notices two greys that should have matched.

There are no primitives. Buttons, selects, badges and tooltips are re-styled at each call site;
`SessionSharing.tsx` carries its own local `control` style object, `App.tsx` has a bespoke tooltip.
There is **no dialog component at all**, which is why destructive confirmation is `window.confirm()`
and error reporting is `alert()`.

### Navigation disappears exactly where you need it

The tab strip is hidden on detail routes by a regex (`!/^\/(jobs|sessions)\/./`). On a session page —
where a user spends most of their time — there is no navigation, no breadcrumb, and no indication of
where you are. "Back" is `window.history.back()`, which is not the same as "up".

The six tabs are also flat and unweighted: Jobs, Sessions, Tasks, Projects, Repos, Events sit at equal
prominence, and there is nowhere obvious to put the surfaces phase 8 still owes (teams, grants, audit,
agent administration).

### Server state is hand-rolled

Data fetching is `usePolling` plus `useState` plus, in several places, `.catch(() => undefined)`. There
is no caching, no request dedupe, no shared state between components that need the same data, and no
consistent error surface — a failed fetch frequently renders as nothing at all.

**One property of `usePolling` must survive any replacement:** it stops polling when the tab is hidden,
and its doc comment explains why — an idle background tab used to poll every 5 seconds, keeping the API
warm and hitting Azure SQL continuously. That is a **cost control**, not a micro-optimization.

### Identity is invisible under local-dev auth

`UserInfo` reads `useMsal()`, so on the local stack it renders nothing. There is no name in the header,
no sign-out, and switching identity requires typing into the browser console — which
`TESTING-LOCALLY.md` currently has to instruct people to do.

### Other current facts, for whoever picks this up

- TanStack Router **is already a dependency** (v1.170) but uses the **deprecated class API**
  (`new RootRoute()`, `new Route()`) rather than `createRootRoute`/`createRoute`.
- TanStack Query is **not** present.
- The bundle is **803 kB (225 kB gzip)**, already past Vite's warning threshold, with no code splitting.
- There are **no web tests of any kind** — no vitest, no testing-library.

## Goals

1. **One place to change the look.** Design tokens and a small set of primitives; no component invents
   its own colour or spacing.
2. **Navigation that works on every route**, including detail pages, with a clear sense of place.
3. **The agent transcript as a first-class chat surface** — streaming, tool calls, and markdown handled
   by a library built for it rather than by bespoke branching.
4. **Server state through TanStack Query**, preserving the tab-hidden pause.
5. **Room for what phase 8 still owes** — teams, grants, audit, agent administration — so those land as
   pages rather than as another top-level tab each.
6. **The access-control semantics survive the reskin.** They are the newest and least-exercised part of
   this UI and the easiest to lose in a rewrite. Specifically: `404` renders as "not found" and **never**
   as "no permission"; controls are gated on the session's `access` field; sharing and visibility remain
   creator-only.

## Non-goals

- **Any API or contract change.** `api-types.ts` is generated from the API (ADR-14) and is the input
  here, not something to edit. If the redesign genuinely needs a new field, that is a separate change
  with its own regenerate-and-verify step.
- **Building every missing phase-8 surface.** Leave them obvious homes; building them is phase 8's job
  and can follow.
- **Changing the local-dev auth seam's security properties.** It may get a proper sign-in/sign-out UI;
  it must not become reachable in a deployed environment. `LocalDevAuthGate` still decides.
- **A light theme**, unless the chosen tooling makes it nearly free.
- **Replacing the transcript transport.** `RemoteSession` from `@orchestra/agent-client` stays; it is
  shared with the TUI and is not a web concern.

## Design

### Proposed stack

| Concern | Proposal | Why |
|---|---|---|
| Styling | **Tailwind v4** | The decisive reason is compatibility, not preference: assistant-ui and shadcn/ui both ship Tailwind-based components. Choosing anything else means restyling every component the other two libraries give you free |
| Primitives | **Radix Primitives**, wrapped locally in shadcn style | Headless and accessible — dialogs, dropdowns, tooltips, tabs. Copy-in components stay editable rather than fighting a theme API |
| Agent chat | **assistant-ui** via `useExternalStoreRuntime` | Orchestra already owns transcript state in `RemoteSession`; the external-store runtime is the adapter that does not require handing state ownership over |
| Server state | **TanStack Query v5** | Caching, dedupe, consistent error/loading. Replaces `usePolling` + `useState` |
| Routing | **TanStack Router**, migrated to the current API | Already a dependency; only the deprecated construction style needs replacing |

### The transcript is the hard part

`TranscriptMessage` has roles `user | assistant | tool | system | log`. The first three map onto
assistant-ui concepts (`tool` becomes a tool-call part). **`log` does not map to anything** — it is
worker stdout, currently interleaved into the same list and hidden behind a "Worker logs" checkbox
persisted in `localStorage`.

Deciding where worker logs go is the central design question of this redesign, not a detail. Options:
a separate collapsible panel or drawer; a filtered view of the same thread; or keeping them inline as
a custom message part. The current interleaving is genuinely useful for debugging a stuck agent, so
"move them somewhere else" is a real trade, not an obvious win.

Also note `isStreaming`, `isError`, `origin` (which client sent a follow-up — this is what makes
multi-client sessions legible), `model`, and `contextUsage`. None of these are decoration; they should
survive.

### Carried forward from `web-ui-revamp.md`

Still wanted, and cheaper to do inside this work than after it:

- **shadcn/ui "New York" on a zinc base.** Neutral greys, restrained accent, generous spacing,
  consistent radii and type. The current GitHub-dark palette reads as "developer dashboard" rather
  than a product.
- **Better markdown.** `react-markdown` + `remark-gfm` are already in use in `TranscriptFeed`; add
  syntax-highlighted code blocks, tables, task lists, and copy-to-clipboard on code.
- **Quiet tool and log affordances** — collapsed by default, expandable. This is the same decision as
  WQ-03 seen from the visual side.
- **Inline file and diff previews** when a tool reads or writes a file, instead of a raw monospace
  blob. This is also the first slice of the deferred file-explorer/diff-review work, so keep the
  seam clean.
- **Sessions first, jobs after.** Migrate `TranscriptFeed`, `SessionView`, `SessionsPage`,
  `NewSessionPage`, then `JobView`/`Dashboard`/`TaskBoard`. Incremental beats a big-bang reskin, and
  sessions are both the newest surface and the highest-value one.

### Navigation

A persistent shell — sidebar or a header that does not vanish — present on **every** route including
detail pages, with breadcrumbs so "up" exists as a concept distinct from "back". Group the current six
tabs into something weighted (work vs. configuration), and leave a home for teams, grants, audit and
agent administration.

[`spec/ui-navigation.md`](../ui-navigation.md) documents the current route table and the properties
that must survive: every view has a shareable, bookmarkable URL; browser back/forward work without
manual state; route params are type-checked. **That document describes the routes as they are, so it
has to be updated with them** — it is not a wish list, it is the map.

### Preserving the cost control

Whatever replaces `usePolling` must not poll a hidden tab. In TanStack Query terms that is
`refetchIntervalInBackground: false` — the default, but **set it explicitly and comment why**, because a
future "let's keep data fresh" change would otherwise silently restore continuous background load
against Azure SQL.

### What must not regress

- The **local-dev sign-in path** (`AuthGuard` → `LocalDevSignIn`) and MSAL must both keep working.
  `main.tsx` skips `MsalProvider` entirely in local-dev mode, so nothing in the new shell may call
  `useMsal()` unconditionally where it can render in that mode.
- `localDevAuthHeaders()` must keep being applied to both `api.ts` requests and the `RemoteSession`
  `headers` option, or the transcript stream stops working locally.
- **`TESTING-LOCALLY.md` §4 describes specific UI affordances** (the Share button, the read-only badge,
  the disabled composer's wording, "not found"). It is the human walkthrough for the whole product and
  it must be updated in lockstep — a testing guide that describes a UI that no longer exists is worse
  than no guide, because it produces false bug reports.
- `scripts/verify-local-stack.sh` is API-level and should be unaffected. If a UI change makes it fail,
  something structural broke.

## Open questions — resolved

| # | Question | Answer |
|---|---|---|
| WQ-01 | Tailwind, or something else? | **Tailwind v4.** The original argument holds: assistant-ui and shadcn both ship Tailwind components. Its CSS-first `@theme` also makes the tokens literally one file, which is goal 1. |
| WQ-02 | Radix **Primitives** or **Themes**? | **Primitives**, wrapped shadcn-style. Themes ships its own styling layer and would have left two theme systems to reconcile. Roughly eight components: Button, Badge, Alert, Card, Dialog, DropdownMenu, Field/Input/Select/Textarea, Table, Tooltip, plus Feedback and Page helpers |
| WQ-03 | Where do worker logs go? | **They stay interleaved in the thread**, restyled as a quiet collapsed part that shows a line count, with the existing `localStorage` toggle intact. The ordering *is* the debugging information — which log lines fell between which tool call and which piece of assistant text. A drawer keeps every line and throws that away. What was wrong was the *weight*, not the position |
| WQ-04 | Build the missing phase-8 surfaces, or leave homes? | **Leave homes.** `/teams`, `/audit` and `/agents` are marked "soon" and render a placeholder pointing at the `orca` command. They make no API call, so they cannot 403 for someone who can see the nav entry |
| WQ-05 | Light theme? | **No.** The `:root` / `@theme inline` split makes adding one a single block later, but "the tokens allow it" is not "somebody has looked at every page in it" |
| WQ-06 | Do web tests arrive with this? | **Yes, but scoped.** vitest + testing-library, covering the transcript adapter and the access-control gating on the composer — the two things this work was most likely to break silently. 22 tests. The list pages have no coverage, and that is a stated debt rather than an implied one |
| WQ-07 | Code splitting | **Landed with the redesign**, not after. Every route uses `lazyRouteComponent`; `transcript` and `msal` are named chunk groups. One 807 kB chunk with a Vite size warning became entry 306 kB + ui 137 kB + transcript 161 kB (lazy) + msal 264 kB, with no warning |
| WQ-08 | *(new)* assistant-ui | **Adopted.** An earlier revision of this spec recorded it as rejected. That was wrong — see below |

### WQ-08: assistant-ui, and a correction

assistant-ui is used, over `useExternalStoreRuntime`, exactly as originally proposed:
`RemoteSession` keeps ownership of transcript state and assistant-ui renders it.

**An earlier revision of this document claimed the library was broken and had to be replaced by a
hand-written thread. That claim was false and has been withdrawn.** It rested on a test that asserted
synchronously immediately after `rerender()`. assistant-ui commits message changes asynchronously —
the external store notifies, `useSyncExternalStore` schedules, React commits on a later tick — so a
synchronous read sees the previous list and is indistinguishable from a component that never
re-rendered. With `findBy*`/`waitFor` the same assertions pass.

Two real defects were hiding behind that wrong conclusion, and both are now fixed:

1. **An unstable `components` object on `ThreadPrimitive.Messages`.** That primitive is wrapped in
   `memo` with a comparator that compares the *individual* component identities rather than the
   object. Passing a fresh object literal holding stable components makes the comparator report
   "unchanged" on every render, so the list never re-renders after mounting — and it mounts before
   the event log has replayed, so it renders an empty thread forever. Fixed by hoisting the object to
   a module constant, with a comment at `MESSAGE_COMPONENTS` explaining why it must stay there.

   Note the trap: an *unstable* components object whose members are also unstable accidentally works,
   because the comparator then sees a change. That is why a minimal reproduction rendered correctly
   while the real component did not.

2. **assistant-ui does not survive React StrictMode.** Under StrictMode's simulated unmount/remount
   the runtime core keeps its messages — `thread.getState()` is correct, and so is the store scope's
   `thread.messages.length` — but `ThreadPrimitive.Messages` renders nothing. Reproduced on **0.15.1**
   and **0.15.2** under React 19.2, with StrictMode as the only variable. StrictMode is therefore off
   in `main.tsx`, with the reasoning recorded there.

   This only ever affected development: React strips StrictMode from production builds, so a deployed
   portal renders correctly either way. That is precisely what made it dangerous — the symptom
   appeared only where we work, and looked like an outright library failure.

**The lesson worth keeping:** the first conclusion was reached from a test rather than from the
running product, and it was confidently written into this spec. `Thread.test.tsx` now carries a note
at the top of its suite explaining why every runtime-dependent assertion must await.

### Syntax highlighting and rich tool output

Delivered rather than deferred, reversing an earlier decision to skip them:

- **Shiki** highlights fenced code blocks. Grammars and the highlighter are `import()`ed on first use,
  so a transcript with no code costs nothing. The **JavaScript regex engine** is used instead of
  Oniguruma, which avoids a ~620 kB WASM payload for a chat surface.
- **Unified diffs render as diffs** — per-file header with added/removed counts, old/new line gutters,
  and additions and removals as distinct kinds of line. Auto-expanded, because a diff is the thing you
  actually want to read.
- **Path listings render as a tree.**
- **Tool rows name the file they touched**, parsed from the call's arguments, so a row reads
  `write src/router.tsx` rather than just `write`.

Which renderer is used is chosen from the **shape of the output**, not the tool's name: agents differ
on whether it is `edit_file`, `apply_patch` or `str_replace`, but a unified diff always has hunk
headers. Everything falls back to monospace text, which is never wrong, only plain. The sniffing is
covered by tests, including the cases it must *not* claim — prose that mentions diffs, bulleted lists
starting with `+`/`-`, and columnar output like `ls -la`.

## Related docs

- [`../../TESTING-LOCALLY.md`](../../TESTING-LOCALLY.md) — the human walkthrough this must keep true
- [`access-control.md`](access-control.md) — the rules the UI has to express faithfully
- [`web-portal-agent.md`](web-portal-agent.md) — the existing portal spec and its phases
- [`../decisions.md`](../decisions.md) — ADR-14 (generated contract), ADR-18 (the 404/403 seam)
- [`../../handoffs/HANDOFF-access-control-phase7.md`](../../handoffs/HANDOFF-access-control-phase7.md) — phase 8's outstanding web surfaces
