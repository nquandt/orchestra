# Web UI navigation and routing

**Status:** 🟢 Current as of 2026-08-01 (web redesign).
**Spec of record for the redesign:** [`openspecs/web-redesign.md`](openspecs/web-redesign.md).

This document is the **map, not a wish list**. If you change the route table, change this with it or
move it to [`archive/`](archive/) — the standing rule for every spec in this repo.

## Properties that must survive any change

- **Shareable URLs** — every view has a permanent address (`/sessions/abc123`).
- **Browser history** — back and forward work without manual state.
- **Deep linking** — the app can be loaded at any route, and detail routes are the ones people
  actually paste to each other.
- **Type-safe params** — route parameters are checked at compile time.
- **Navigation on every route** — including detail pages. See "The shell" below; this one was
  violated for most of the portal's life and is the reason the redesign happened.

## Route table

| Path | Component | Group | Notes |
|---|---|---|---|
| `/` | — | — | Redirects to `/sessions` via `beforeLoad` |
| `/sessions` | `SessionsPage` | Work | Interactive agent sessions |
| `/sessions/new` | `NewSessionPage` | Work | Declared before `$sessionId` |
| `/sessions/$sessionId` | `SessionView` | Work | Transcript, sharing, PR, end session |
| `/jobs` | `Dashboard` | Work | Autonomous runs, with the new-job form |
| `/jobs/$jobId` | `JobView` | Work | Transcript, steer/follow-up, cancel, archive |
| `/tasks` | `TaskBoard` | Work | Kanban. Accepts `?task=<id>` to open a task |
| `/projects` | `ProjectsPage` | Catalog | |
| `/repos` | `ReposPage` | Catalog | |
| `/events` | `EventsFeed` | Activity | Live SSE feed, filtered **per event** by job readability |
| `/teams` | `TeamsPage` | Organisation | Placeholder — see "Homes for unbuilt surfaces" |
| `/audit` | `AuditPage` | Organisation | Placeholder |
| `/agents` | `AgentsPage` | Organisation | Placeholder |

Anything unmatched renders the root route's `notFoundComponent`. Note that this is **not** the same
as a resource 404 — see "The two kinds of not-found" below.

### Root redirect

`/` redirects in `beforeLoad`, not by calling `navigate()` while rendering. Redirecting from a render
body fires navigation as a side effect of rendering, which strict mode runs twice.

### `/sessions/new` vs `/sessions/$sessionId`

The static route is declared first. TanStack Router ranks static segments above dynamic ones anyway,
so this is belt and braces — but relying on that silently is how `/sessions/new` becomes a detail
page for a session called "new".

## The shell

`AppShell` renders a sidebar and a header on **every** route. This is the structural fix the redesign
existed for: the previous tab strip was hidden on detail routes by the regex
`!/^\/(jobs|sessions)\/./`, which removed all navigation from the session view — the page users spend
the most time on.

- **Sidebar**, grouped and weighted: **Work** (Sessions, Jobs, Tasks), **Catalog** (Projects, Repos),
  **Activity** (Events), **Organisation** (Teams, Audit, Agents). Collapses to an icon rail below
  Tailwind's `lg` breakpoint — one DOM tree, not a second mobile layout.
- **Breadcrumbs** in the header, so **up** exists as a concept distinct from **back**. They are not
  the same affordance: arriving at a session from a link in the events feed and pressing Back returns
  you to the feed, not to the list the page belongs under.
- **Identity menu**, working under both MSAL and the local-dev header seam. It branches on
  `isLocalDevAuth()` the same way `AuthGuard` does, so only the MSAL subtree calls `useMsal` — a
  component that calls it unconditionally will crash the local stack, where `main.tsx` skips
  `MsalProvider` entirely.
- The shell owns the viewport height and `<main>` is the only scroll container, which is what lets
  the session view be `h-full` with an internally scrolling transcript instead of the
  `calc(100dvh - 5.5rem)` magic number it used to carry.

## The two kinds of not-found

Keep these distinct; conflating them leaks information the API deliberately withholds.

1. **No such route** — `/nonsense`. Rendered by `NotFoundPage`. Nothing to do with authorization.
2. **A resource you cannot read** — `/sessions/<someone-elses-id>`. The API answers **404**, meaning
   "not readable, and we decline to say whether it exists" (ADR-18 decision 4). Rendered by
   `AccessErrorState`, whose copy must never contain "permission", "access" or "allowed": telling
   someone they lack access to a thing tells them the thing exists.

`AccessErrorState` also handles **403** — readable, but this action is not permitted — which *is*
safe to state plainly, because the server has already confirmed readability.

## Homes for unbuilt surfaces

`/teams`, `/audit` and `/agents` are marked "soon" in the sidebar and render a placeholder naming the
`orca` command that does the job today. They exist so those surfaces land as pages when phase 8
builds them, rather than as three more top-level tabs.

They deliberately **make no API call**. The audit log is readable only by a team owner, so a page
that fetched it would 403 for most people who can see the nav entry — offering a control that can
only fail is the pattern the rest of the portal is careful to avoid.

## Code splitting

Every page is loaded with `lazyRouteComponent`, and `defaultPreload: 'intent'` fetches a route's
chunk on link hover, so the split is invisible in normal navigation. Two chunk groups are named
explicitly in `vite.config.ts`:

- **`transcript`** — the markdown pipeline, shared by the session and job views. Shared by exactly
  two lazy routes, which is enough for the bundler to hoist it into the entry chunk where it would
  load on every route that never renders a transcript.
- **`msal`** — imported during bootstrap so it cannot be lazy, but split to stay cacheable across
  deploys since it changes far less often than our code.

## Adding a route

1. Create the page component with a **named** export.
2. Add a `createRoute` entry in `router.tsx` using `lazyRouteComponent(() => import(...), 'Name')`.
3. Add it to `rootRoute.addChildren([...])`.
4. If it is a primary view, add it to `NAV` in `components/shell/nav.ts` — the breadcrumb's section
   labels are derived from that same list.
5. Update the route table above.

## Search params

Declare them with `validateSearch` even when the component reads them another way. `TaskBoard` reads
`?task=` off `window.location.search`, and an undeclared search param is not guaranteed to survive
navigation — the deep link from a job to its task depends on it.

```typescript
validateSearch: (search: Record<string, unknown>) => ({
  task: typeof search.task === 'string' ? search.task : undefined,
}),
```

## Version display

The header shows `v<version> (git|docker: <hash>)` with a tooltip carrying the full hash, commit date
and build time. Values are injected at build time by `vite.config.ts` as `__GIT_COMMIT_HASH__`,
`__GIT_COMMIT_DATE__`, `__DOCKER_IMAGE_ID__` and `__APP_BUILD_TIME__`; `version` comes from
`package.json`. Docker builds pass `DOCKER_IMAGE_ID` as a build arg, and "unknown" simply means the
build had no git repo and no image id.

## Related documents

- [`openspecs/web-redesign.md`](openspecs/web-redesign.md) — the redesign spec and its decisions
- [`openspecs/web-portal-agent.md`](openspecs/web-portal-agent.md) — the portal's session surfaces
- [`decisions.md`](decisions.md) — ADR-14 (generated API contract), ADR-18 (the 404/403 seam)
- [`../TESTING-LOCALLY.md`](../TESTING-LOCALLY.md) — the human walkthrough this must keep true
