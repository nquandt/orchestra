# HANDOFF — Web portal redesign, delivered

**To:** whoever touches `src/Orchestra.Web` next
**Date:** 2026-08-01
**Spec of record:** [`spec/openspecs/web-redesign.md`](../spec/openspecs/web-redesign.md) — 🟢 Delivered,
with all seven open questions answered and one new one (WQ-08) added and answered
**Brief this delivers:** [`archive/HANDOFF-web-redesign.md`](archive/HANDOFF-web-redesign.md)
**State:** 34 commits on `main`, **none pushed**. Do not push — see §7.

---

## 1. What is here now

A portal with a design system, navigation that exists everywhere, a chat surface that behaves like
one, and — for the first time — an agent turn that actually runs on the local stack.

The transcript is built on **assistant-ui** over `useExternalStoreRuntime`, as the spec proposed.
An intermediate commit removed it on a mistaken diagnosis and reimplemented the thread by hand; that
was reverted once the real causes were found. WQ-08 in the spec has the full account, and §3 has the
two things that must not be undone.

| | Before | After |
|---|---|---|
| Styling | 100% inline styles; six hex values re-typed across ~15 files | Tailwind v4, one token file. `grep -rE '#[0-9a-f]{6}' src` returns **one** hit, the pre-React bootstrap error page, commented to say why |
| Primitives | None; no dialog at all | 13 components. `window.confirm()` and `alert()` are gone |
| Navigation | Six flat tabs, hidden on detail routes by a regex | Grouped sidebar + breadcrumbs on **every** route |
| Identity | MSAL-only, so invisible on the local stack | Works in both modes, with a "Switch identity" menu |
| Router | Deprecated class API, no splitting | `createRoute`, every page lazy |
| Server state | `usePolling` + `useState`, several `.catch(() => undefined)` | TanStack Query |
| Chat | Bespoke per-role list | assistant-ui: grouped turns, collapsed tools/logs, streaming carets |
| Code blocks | Plain monospace | Shiki-highlighted, lazily loaded, with copy |
| Tool output | Monospace blob | Diffs render as diffs, path lists as trees, files highlighted |
| Tests | None | 37 web + 6 agent-client |
| Bundle | One 807 kB chunk, over Vite's warning | 306 entry / 137 ui / 161 transcript (lazy) / 264 msal, no warning |

---

## 2. What I changed about the access-control affordances, and how I verified it

**Short version: nothing was weakened, and one thing that was already broken got fixed.**

The gates are unchanged in meaning. They are still `canSteer()` / `isOwner()` over `session.access`,
and every one now carries a comment naming the level it needs, so a future refactor has to delete a
sentence saying "steer" before it can delete the gate.

What changed structurally:

- **The 404/403 split is now one component**, `AccessErrorState` in `pages/RouteStatus.tsx`, rather
  than a decision re-made per page. Its doc comment states the rule: 404 copy must never contain
  "permission", "access" or "allowed", because telling someone they lack access to a thing tells them
  the thing exists. 403 *may* say so plainly, since the server already confirmed readability.
- **The composer's gate is enforced at the send boundary, not just on the button.** `canSend` hides
  Send *and* is re-checked inside the submit handler.
- **Send is absent rather than disabled** for a viewer. A greyed-out button still advertises an
  action they cannot take.
- **Bug fixed: `fetchJob` never checked `res.ok`.** A 404 was parsed as if it were a `Job`, so
  `/jobs/<not-yours>` rendered a detail page of blanks instead of "not found". Under the phase-6
  rules a colleague's job is a *routine* 404, so this was on the normal path, not an error path. Six
  other fetchers had the same hole; seven more returned `[]` on failure, making a broken request
  indistinguishable from an empty list.

### Verified by hand, two identities, against the running stack

Every step of `TESTING-LOCALLY.md` §4, asserted in the browser rather than eyeballed:

| Check | Result |
|---|---|
| Outsider opens a private session | "Session not found"; **zero** occurrences of permission/forbidden/denied/unauthorized in the DOM; no composer |
| Owner's share picker | Lists Local Admin and Local Member by name and email; does **not** list self or Outsider |
| Viewer's session view | `read-only` badge; composer `disabled`; placeholder and viewer sentence exact; **Share / Create Pull Request / End session / Add repo / Send all absent** |
| Collaborator | Can type and send; End session appears; **Share still absent** (creator-only holds) |
| Share revoked | Back to "not found", transcript gone |
| Visibility `team` | Member reads it; Outsider still 404 |
| Visibility back to `private` | Member 404; session absent from their **list** *and* their **events feed** |
| Audit log | 200 owner / 403 member; the visibility change is recorded |
| `/jobs/<not-yours>` | "Job not found" — the bug above |

Plus a permanent guard: `Thread.test.tsx` has a dedicated *"Thread access control"* block asserting
the viewer state, including that `onSend` is never called even when the composer is driven directly.
That is the piece the brief warned would fail silently, so it is pinned rather than left to review.

`scripts/verify-local-stack.sh` still reports **45 passed, 0 failed, 2 skipped**.

---

## 3. Things that will bite you

- **`MESSAGE_COMPONENTS` in `Thread.tsx` must stay a module constant.** `ThreadPrimitive.Messages`
  is `memo`'d with a comparator that compares the *individual* components inside the object, not the
  object. Inline it and the comparator reports "unchanged" forever, so the list never re-renders after
  mounting — and it mounts before the event log has replayed, so the transcript stays empty. Nothing
  errors. The comment above the constant explains it; do not "simplify" it away.

- **StrictMode is off in `main.tsx`, deliberately.** assistant-ui's external-store runtime does not
  survive StrictMode's simulated remount: the core and the store scope both hold the right messages
  and `ThreadPrimitive.Messages` renders nothing. Confirmed on 0.15.1 and 0.15.2 under React 19.2.
  Production is unaffected (React strips StrictMode there), which is what made it hard to see. Do not
  re-enable without opening a session and checking the transcript by hand.

- **Anything in `Thread.test.tsx` that depends on the runtime must `await`.** assistant-ui commits
  message changes asynchronously. A synchronous `getByText` right after `rerender()` sees the previous
  list and looks exactly like a component that never re-rendered — that misreading cost this project
  a wrong decision once already. The suite carries a note saying so.

- **`refetchIntervalInBackground: false` in `lib/queryClient.ts` is a cost control, not a default to
  tidy away.** An idle background tab used to poll every 5s and hold Azure SQL awake. It is set
  explicitly with a long comment for that reason. The failure mode is a cloud invoice; no test
  catches it.

- **The transcript must never go into TanStack Query.** It is push, via `RemoteSession`, which owns
  its own state and replays the event log before resuming the stream. Query owns the polled metadata
  around it.

- **`localDevAuthHeaders()` still has to reach two places** — `apiFetch` and the `headers` option on
  `createRemoteSession` in `SessionView`. Drop the second and the transcript silently stops loading
  locally while everything else keeps working.

- **Nothing in the new shell may call `useMsal()` unconditionally.** `main.tsx` skips `MsalProvider`
  entirely under local-dev auth. `UserMenu` branches on `isLocalDevAuth()` the same way `AuthGuard`
  does; copy that pattern.

- **The auto-scroll "stuck to bottom" flag is a ref on purpose.** As state it produced a
  render → scroll → render loop that hung the tab hard enough to stop responding to the debugger. The
  comment says so; please leave it a ref.

- **`TaskBoard.tsx` is the least-reworked file here.** It was converted in place — style constants to
  class constants, its two badges to the shared `Badge`, its hand-rolled modal to the Radix Dialog —
  rather than rewritten. If something looks off, look there first.

---

## 4. Bugs found and fixed that were not in scope

Found by running the system, as usual. All fixed, all with regression tests.

1. **No agent turn had ever run on the local stack.** The worker forces AMQP-over-WebSockets, which
   is correct in Azure (a sandbox's egress is HTTPS-only) but impossible against the Service Bus
   emulator, which serves plain AMQP on 5672. Every local worker exited 1 within a second. The
   regression missed it because its agent-turn assertion is skipped for a *different* reason
   ("FOUNDRY_* not configured") — **the two gaps concealed each other**, and configuring a model
   alone would not have helped. `src/Orchestra.Worker/src/sb-transport.ts`, 6 tests.

2. **Every tool call rendered twice, in the portal and the TUI alike.** `reduceHarnessEvent` reduces
   one event per call but built its `toolsByCallId` map as a local, so the map was always empty when
   `tool_execution_end` arrived and it pushed a second message — one row with arguments and no
   result, then another with a result and no arguments. The assistant path in the same file already
   had a rebuild-from-state recovery for exactly this; tool calls did not. Fixed symmetrically by
   persisting `toolCallId` on the message. 6 tests.

3. **`res.ok` unchecked in seven fetchers, and swallowed entirely in five mutations.** Detailed in §2.
   `createJob` was the sharpest after `fetchJob`: a spend-limit refusal (429) was parsed as a `Job`,
   so the portal navigated to a job that had never been created.

4. **An empty transcript rendered a blank panel** instead of "Connecting to session…".

---

## 5. What I deliberately left

- **A light theme (WQ-05)** — tokens are structured for it, nobody has looked at a page in it.
- **Phase 8's surfaces (WQ-04)** — homes only.
- **Tests for the list pages (WQ-06)** — the suite is deliberately narrow.
- **MSAL is still eager** (264 kB). It is needed at bootstrap in any deployed environment, so making
  it lazy only helps local dev.

---

## 6. Debts this created

- **D-W0** — **StrictMode is disabled**, so we no longer get its double-invoked effects, which is the
  check that catches missing cleanup. Blocked on assistant-ui; see §3.
- **D-W1** — `TaskBoard.tsx` still has ~29 inline `style` objects for layout (no colours). It is the
  one page not rebuilt on the primitives.
- **D-W2** — `usePolling` still exists and is still used by `TaskBoard` and `useJobTranscript`.
  Everything else is on Query. Finishing the migration would let the hook go, and with it the second
  place the tab-hidden rule is implemented.
- **D-W3** — no test covers the list pages or the router.
- **D-W4** — the Organisation placeholder pages are honest but inert; they should become real pages
  or be removed, not linger.

---

## 7. Ground rules, unchanged

- **Commit with `--no-gpg-sign`** — GPG hangs in this repo.
- **Do not push.** Pushing `main` auto-deploys, and deploying requires dropping the cloud database
  first ([`HANDOFF.md`](../HANDOFF.md) §4). The owner's decision, not an agent's.
- Suites: in `src/Orchestra.Web`, `bun run typecheck`, `bun run bundle` **and** `bun run test`.
  `bash scripts/typecheck-ts.sh` for all packages. `bash scripts/verify-local-stack.sh` must stay at
  **45/0/2**. `dotnet test tests/Orchestra.Shared.Tests` stays at **226/226** (untouched here).
- Known pre-existing failure, not mine and confirmed against a clean tree:
  `src/Orchestra.Worker/src/bootstrap/git-env.test.ts` (Windows backslash escaping).
- **Specs match reality or move to `spec/archive/`.** `ui-navigation.md` was rewritten for the new
  route table; `web-redesign.md` is marked Delivered; `TESTING-LOCALLY.md` §4 was updated in lockstep
  with the affordances it names, and gained a §7 on running a real agent turn.

### One thing worth repeating

Everything in §4 was found by *running* the system, and none of it by reading the code. Two of the
four had been true for as long as the code existed and had never been noticed, because the thing that
would have revealed them was skipped for an unrelated reason. When a check is skipped, the reason
given for the skip is not necessarily the only thing wrong.
