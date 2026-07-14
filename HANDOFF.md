# HANDOFF — Sessions web UI (Phase W1) shipped (2026-07-14)

Context for the next agent. This session (a) wrote the **web portal agent**
proposal — [spec/openspecs/web-portal-agent.md](spec/openspecs/web-portal-agent.md),
the browser as a first-class driver of interactive sessions, phases W1–W5 — and
(b) implemented, deployed, and verified **Phase W1**: sessions in Orchestra.Web.

## What shipped (commits ab15b74 + b31988a, deployed + verified end-to-end)

- **`/sessions`** list page: status chips (WaitingHuman loud), repo/branch/model,
  PR link, End action. **`/sessions/{id}`** detail: attaches via the *shared*
  `RemoteSession` client from `@orchestra/agent-client/remote` (event-log replay
  through the reducer, then live SSE with `?since=` — the exact TUI `--attach`
  path), live transcript via new shared `TranscriptFeed` component, follow-up
  composer, Create PR, End session. Closing the page **detaches** (dispose
  without abort) — never ends the session.
- **Browser-bundle enablement:** `@orchestra/harness` now has a
  `./turn-outcome` subpath export; `event-reducer.ts` imports runtime helpers
  from it so Web bundles never pull the full harness/agent chain (verified via
  `vite build`, 264 modules, no Node builtins).
- **Web tsconfig:** dropped `noUnusedLocals`/`noUnusedParameters`/
  `erasableSyntaxOnly` — `tsc -b` now type-checks imported workspace sources
  which don't hold to them; eslint still lints Web's own code.
- **API Dockerfile:** SPA build stage now copies Agent/Harness/AgentClient
  sources (first deploy failed with TS2307 without them — gotcha 11 below).

Verified live against the deployment (headless script driving `RemoteSession`
exactly as SessionView does): create → reply → `GET /api/sessions` lists it →
detach → re-attach by id (transcript rehydrated) → follow-up answered →
`DELETE` → status `Cancelled`. Deployed bundle grep-confirmed to contain the
new routes. Verification branch on origin was deleted afterwards.

## Gotchas (11 now; 1–10 in git history of this file, all still valid)

11. **The API image's SPA build stage needs sources for every workspace package
    the Web import-graph touches** — package.json stubs alone give TS2307 only
    in Docker (locally node_modules links reach the real sources). If Web gains
    a new workspace import, add a `COPY` line to `src/Orchestra.Api/Dockerfile`.
12. **Don't import `@orchestra/agent-client` (main) in Web** — only
    `…/remote`. Main pulls `local-session` → full harness → `@orchestra/agent`
    (Node APIs). Same rule as Tauri mobile.

## Environment facts (unchanged)

- Deployed API/SPA: `https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io`
  (RG `rg-orchestra-v2`, sandbox group `orchestra-sandbox-group`).
- `~/.orca/config.json` points at the deployed API.
- Stray sessions predating this work were left alone (`orca session list`).

## Next steps (per web-portal-agent.md phasing)

1. **Phase W2 — web chat quality:** assistant-ui spike (ExternalStoreRuntime
   adapter over `TranscriptState`) vs. presentational-only fallback
   (react-markdown + shiki); markdown/tool rendering; `origin` marker on
   follow-ups (API + reducer + both UIs); NEEDS_HUMAN affordance polish.
2. **JobView reducer migration** (deferred from W1): JobView still has parallel
   `assembleMessages` — it renders event types the reducer doesn't cover yet
   (hitl `extension_ui_request`, `agent_log`, steer-vs-follow-up). Extend the
   reducer, then swap JobView to `TranscriptFeed`.
3. **Phase W3 — create from web (0–1 repos):** `/sessions/new`, `RepoIds`
   registry-first API with `RepoUrl` back-compat, repo-less worker profile.
4. **Phase W4/W5** — multi-repo sessions (after projects-and-repos Phase C),
   then mid-session repo add (`add_repo` command + `allowAgentRepoAdd`).

## Working agreements observed

- Commit with `--no-gpg-sign` (GPG hangs on this machine).
- Every push to `main` auto-deploys (`gh run list --workflow deploy-azure.yml`);
  spec-only pushes don't trigger it (paths filter is `src/**`).
- Specs match reality — sessions-web-ui.md carries Implementation notes.
- Test suites: `bun test` in Worker / AgentClient / Cli / Harness;
  `dotnet test tests/Orchestra.Shared.Tests`; `bun run typecheck` in touched
  TS packages; `bun run bundle` in Web to catch browser-bundle breakage.
