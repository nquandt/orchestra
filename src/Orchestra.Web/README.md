# Orchestra Web

The portal: React + TypeScript, served by `Orchestra.Api` in a deployment and by Vite in
development. Monitors and drives jobs, interactive agent sessions, tasks and events.

**Read [§ Traps](#traps) before changing the transcript or anything access-control shaped.** Every
item there is something that has already gone wrong, silently, at least once.

## Stack

| Concern | Choice |
|---|---|
| Framework | React 19.2 |
| Build | Vite 8 (Rolldown) |
| Styling | **Tailwind v4**, tokens in `src/index.css` |
| Primitives | **Radix Primitives**, wrapped shadcn-style in `src/components/ui/` |
| Routing | **TanStack Router**, functional API, every route lazy |
| Server state | **TanStack Query** for polled data |
| Chat | **assistant-ui** over `useExternalStoreRuntime` |
| Highlighting | **Shiki**, grammars loaded on demand |
| Tests | **vitest** + testing-library |

Decisions and their reasoning: [`spec/openspecs/web-redesign.md`](../../spec/openspecs/web-redesign.md).
Route table and shell: [`spec/ui-navigation.md`](../../spec/ui-navigation.md).

## Commands

Use **bun**, not npm.

```bash
bun run dev         # Vite dev server, port 5173 (or $PORT)
bun run typecheck   # tsc -b
bun run test        # vitest run
bun run bundle      # vite build
bun run build       # typecheck && bundle
bun run lint
```

`bun run typecheck` **and** `bun run bundle` are both required before calling a change done: the
bundle step catches browser-bundle breakage the typecheck misses.

The dev server proxies `/api` to `http://localhost:5013` (see `vite.config.ts`), so bring the stack up
with [`../../TESTING-LOCALLY.md`](../../TESTING-LOCALLY.md) first, or the portal boots to
"Failed to initialize Orchestra".

## Conventions

### No component may name a colour

`src/index.css` is the only place a colour is defined. Components use semantic utilities —
`bg-card`, `text-muted-foreground`, `border-border`, `text-success` — and never a hex value.
If you need one that does not exist, add a token and a variant, do not inline it.

The one sanctioned exception is the pre-React bootstrap error page in `main.tsx`, which runs before
the stylesheet applies; it says so in a comment. `grep -rE '#[0-9a-f]{6}' src` should return that and
nothing else.

### Primitives, not per-call-site controls

Import from `src/components/ui`. There is a `Dialog` and a `ConfirmDialog`: **do not reintroduce
`window.confirm()` or `alert()`.** `confirm` blocks the event loop, and `alert` throws away the text
of the failure the moment it is dismissed. Failures render as an in-page `<Alert>` next to the thing
that failed.

### Distinguish empty from broken

A failed fetch must not render as an empty list. `services/api.ts` throws a typed `ApiError` rather
than returning `[]`, and pages render `EmptyState` for empty and `Alert` for failed. Several fetchers
used to swallow both.

### Adding a route

1. Named export from `src/pages/`.
2. `createRoute` in `src/router.tsx` with `lazyRouteComponent(() => import('./pages/X'), 'X')`.
3. Add to `rootRoute.addChildren([...])`.
4. If it is a primary view, add it to `NAV` in `components/shell/nav.ts` — breadcrumb labels derive
   from that list.
5. Update the route table in [`spec/ui-navigation.md`](../../spec/ui-navigation.md).

Declare search params with `validateSearch` even if the component reads them another way; undeclared
params are not guaranteed to survive navigation.

## Traps

### assistant-ui: `MESSAGE_COMPONENTS` must stay a module constant

`ThreadPrimitive.Messages` is wrapped in `memo` with a comparator that compares the **individual
components inside** the `components` object, not the object itself. Pass a fresh object literal
holding stable components and the comparator reports "nothing changed" on every render, so the list
never re-renders after mounting. Since the transcript mounts before `RemoteSession` has replayed the
event log, that means **an empty transcript, forever, with no error**.

The inverse accidentally works: an unstable object whose members are *also* unstable (inline arrows)
makes the comparator see a change. That is why a minimal reproduction can render correctly while the
real component does not — do not trust a repro that differs in this.

### assistant-ui: React StrictMode breaks it

Under StrictMode's simulated unmount/remount, the runtime core keeps its messages —
`thread.getState()` is right, and so is the store scope's `thread.messages.length` — but
`ThreadPrimitive.Messages` renders nothing. Confirmed on **0.15.1** and **0.15.2** under React 19.2.

`StrictMode` is therefore off in `main.tsx`, with the reasoning inline. **Production was never
affected** — React strips StrictMode from production builds — which is exactly what made this hard to
see: the symptom appears only where we work. Re-test the transcript by hand before re-enabling it.

### assistant-ui: tests must `await`

assistant-ui commits message changes asynchronously. A synchronous `getByText` immediately after
`render`/`rerender` sees the *previous* list and is indistinguishable from a component that never
re-rendered. Use `findBy*` or `waitFor` for anything runtime-dependent; reserve `getBy*` for chrome we
render ourselves.

Getting this wrong once produced a confident, wrong conclusion that the library was broken, and it was
removed and reimplemented by hand before the real causes were found. `Thread.test.tsx` opens with a
note saying so.

### The tab-hidden poll pause is a cost control

`refetchIntervalInBackground: false` in `lib/queryClient.ts` is set **explicitly**, with a comment,
even though it is the library default. An idle background tab used to poll every 5 seconds and hold
Azure SQL awake — against a serverless database billed for staying up. The failure mode is a cloud
invoice, and no test catches it. Do not "tidy away" the explicit setting.

### The transcript is push, and must never go into TanStack Query

`RemoteSession` from `@orchestra/agent-client` owns transcript state: it replays the event log, then
resumes an SSE stream, and it is shared with the TUI. Query owns the *polled* metadata around it
(session, job, repos, identity). Putting a stream behind a cache means two things believing they own
one truth.

### `localDevAuthHeaders()` has to reach two places

`apiFetch` in `services/api.ts`, **and** the `headers` option passed to `createRemoteSession` in
`SessionView`. Drop the second and the transcript silently stops loading on the local stack while
every other request keeps working.

### Nothing may call `useMsal()` unconditionally

`main.tsx` skips `MsalProvider` entirely under local-dev header auth. Components that can render in
that mode must branch on `isLocalDevAuth()` first, the way `AuthGuard` and `UserMenu` do.

### Access-control affordances fail open

This is the one where nothing errors, no test fails, and the only symptom is a colleague being
offered a button that 403s.

- Controls are gated on `session.access` (`read | steer | own`) via `canSteer()` / `isOwner()`.
  A viewer must not be offered **Share, Create Pull Request, End session, Add repo**, or an enabled
  composer. Each gate carries a comment naming the level it needs.
- **Sharing and visibility are creator-only** (`own`), not `steer`. A collaborator cannot re-share
  your transcript, and a team admin cannot share it for you. This is deliberate (ADR-18).
- **404 must render as "not found", never as "no permission".** 404 means "not readable, and the API
  declines to say whether it exists" — naming permission tells the user the thing exists. 403 *may*
  be stated plainly, because the server has already confirmed readability. Both live in
  `AccessErrorState` (`pages/RouteStatus.tsx`) so the decision is made once.
- `Thread.test.tsx` has a `Thread access control` block pinning the viewer state. Keep it.

Drive [`../../TESTING-LOCALLY.md`](../../TESTING-LOCALLY.md) §4 with two identities before calling any
change to these done.

### Tool output rendering is chosen by shape, not tool name

`parts.tsx` sniffs the *content*: unified diffs get the diff renderer, path listings get the tree,
file contents get Shiki. Agents disagree on whether it is `edit_file`, `apply_patch` or `str_replace`,
but a diff always has hunk headers. Everything falls back to monospace, which is never wrong, only
plain. The sniffs are deliberately conservative and tested against what they must **not** claim —
prose mentioning diffs, `+`/`-` bullet lists, and columnar output like `ls -la`.

## Bundle

Route-level splitting via `lazyRouteComponent`, plus two named chunk groups in `vite.config.ts`:
`transcript` (the markdown pipeline, shared by the two detail routes) and `msal`.

Initial load is roughly: entry 305 kB + ui 137 kB + msal 264 kB + router 23 kB + CSS 35 kB.
Shiki's engine and each language grammar are separate chunks fetched on first use, so a transcript
with no code costs nothing. Shiki uses the **JavaScript regex engine**, not Oniguruma, which avoids a
~620 kB WASM payload.

Keep `bun run bundle` free of Vite's chunk-size warning.

## Testing

`bun run test`. Coverage is deliberately narrow and aimed at what fails silently:

- `components/transcript/adapter.test.ts` — transcript grouping and the WQ-03 worker-log behaviour.
- `components/transcript/Thread.test.tsx` — rendering, and the **access-control gating**.
- `components/transcript/Diff.test.ts` — diff parsing and the content sniffs.

There is no coverage of the list pages or the router; that is a known debt, not an oversight.

## See also

- [`../../TESTING-LOCALLY.md`](../../TESTING-LOCALLY.md) — bring up the stack and drive it by hand
- [`spec/ui-navigation.md`](../../spec/ui-navigation.md) — route table, shell, the two not-founds
- [`spec/openspecs/web-redesign.md`](../../spec/openspecs/web-redesign.md) — the redesign and its decisions
- [`handoffs/HANDOFF-web-redesign-delivered.md`](../../handoffs/HANDOFF-web-redesign-delivered.md)
