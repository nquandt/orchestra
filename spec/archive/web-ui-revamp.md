# OpenSpec (ARCHIVED — superseded): Web UI revamp — cleaner, calmer session/chat surface

> **⚠️ Archived 2026-08-01, superseded by [`../openspecs/web-redesign.md`](../openspecs/web-redesign.md).**
> Never started. Its direction — shadcn "New York" on zinc, calmer chat, syntax-highlighted code,
> collapsed tool/log affordances, inline file and diff previews, sessions-before-jobs migration order —
> is carried forward there rather than dropped. The one thing that changed is scope: this document
> excluded routing and state management ("restyle within TanStack Router"), and the successor lifts
> that exclusion deliberately, adding TanStack Query and a migration off the router's deprecated API.

**Status:** Superseded (was: Proposed, not started)
**Owner:** Orchestra web
**Date:** 2026-07-15

## Motivation

The sessions UI (web-portal-agent.md W1–W5) shipped by reusing the existing
**Jobs** view styling — dense, ad-hoc inline styles, GitHub-dark palette baked
in per element. It works but reads as "developer dashboard," not a calm chat
product. Now that sessions are a first-class, interactive surface, the visual
language should be simpler and more intentional.

## Direction

- **shadcn/ui "New York" style on a zinc base.** Neutral zinc grays, restrained
  accent, generous spacing, consistent radii/typography — a component system
  instead of per-element inline styles. Establishes tokens (color, spacing,
  radius, font) both light and dark.
- **Simpler chat layout.** Roomier message bubbles, clear turn separation, quiet
  tool/log affordances (collapsed by default, expandable). Less chrome.
- **Better markdown.** Already using react-markdown + remark-gfm in
  `TranscriptFeed`; extend to syntax-highlighted code blocks (shiki/highlight),
  tables, task lists, and copy-to-clipboard on code.
- **File previews inline.** When a tool reads/writes a file or a diff is
  produced, render a compact preview (syntax-highlighted, collapsible) rather
  than raw text in a monospace blob.

## Scope notes

- Migrate `TranscriptFeed`, `SessionView`, `SessionsPage`, `NewSessionPage`, and
  eventually `JobView`/`Dashboard`/`TaskBoard` to the shared components. Do it
  incrementally — sessions first (highest-value, newest), jobs after.
- Keep the shared `@orchestra/agent-client` reducer/transcript types as the data
  contract; this is a presentation-layer change only.
- Reassess the assistant-ui vs. hand-rolled decision from web-portal-agent.md W2
  here: a component-library adoption is exactly the moment to revisit whether
  `@assistant-ui/react` (ExternalStoreRuntime over `TranscriptState`) earns its
  keep, versus shadcn primitives + our own thread layout.

## Related future work (own specs when picked up)

- **File explorer / file viewer / diff review** for remote sessions
  (web-portal-agent.md "Future work"): browse the sandbox working tree, view
  files, and review `git diff` at turn boundaries — read-only file API over the
  job command channel + per-turn diff rendering. The inline file previews above
  are the first slice of this.
- **Notifications** (WaitingHuman → browser/push) — pairs with the calmer UI so
  the "agent is waiting for you" signal is unmistakable.

## Non-goals

- No change to session/job semantics, the API, or the event pipeline.
- Not a rewrite of routing or state management — restyle within TanStack Router.

## Related docs

- [web-portal-agent.md](web-portal-agent.md) — the surface being restyled
- [ui-navigation.md](../ui-navigation.md) — routing conventions to preserve
- [agent-clients.md](../agent-clients.md) — shared reducer/transcript contract
