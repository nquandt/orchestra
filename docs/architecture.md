# Orchestra

Orchestra is the opinionated project/work layer above sand's primitives (sandboxes, sessions and identity). It owns projects and work items. A person starts work manually; Orchestra does not pick up ready work automatically. This is version 5 (V5). It replaces the .NET V4, whose rules for projects, members, and work it ports (V4 is in a private archive, not in this repository).

Status: owners and members can create browser project chats with their delegated Sand token and model login. Project work, ordered repository bindings and dispatch are implemented. A person must manually start each dispatch; the current work-item path uses the Orchestra app-only service token on behalf of that person and can retry according to its settings.

## What is in the repository

| Path | What it is |
| --- | --- |
| `services/orchestra-control` | The HTTP service (Bun, TypeScript). Its own database: a SQLite file (in a deploy, kept in Blob Storage by Litestream, as sand). SQLite is the only store. |
| `apps/orchestra-web` | The web app (Vite, React, Tailwind). The service serves the built app under `/app/`. |
| `packages/orchestra-contract` | `@orchestra/orchestra-contract`: the zod schemas and types used by the service, web app, and project-session builder. |
| `packages/repo-key` | `@orchestra/repo-key`: repository-key normalization for project bindings (the same rules as Sand's copy). |
| `packages/entra` | `@orchestra/entra`: the Entra access-token check. Copied from Sand; Orchestra owns this copy. |
| `packages/handoff` | `@orchestra/handoff`: one SQLite writer with Litestream on Blob Storage and a blob lease. Copied from Sand; Orchestra owns this copy. |
| `packages/client-core`, `packages/ui-session` | Entra sign-in, the Sand session client and the shared UI (app frame, theme, states, session chat). Copied from Sand. |
| `images/orchestra/Dockerfile` | The image: the service and the built web app. No Sand code is in it. |
| `scripts/deploy-orchestra.ts` | The deploy to Azure with a profile, into `rg-orchestra` only; the release workflow runs it for a tag (README, "Release and deploy"). |
| `docs/guide.md` | The steps from a deploy to the first dispatched work item. |
| `docs/design/orchestra-6.md` | The design and build plan of Orchestra 6 (5.1.0 is its first phase). |

The `sand` CLI (in the Sand repository) has the Orchestra project-session commands; it calls Orchestra's public API. Orchestra has no CLI of its own.

## Web app

The web app uses the responsive frame and menu of `@orchestra/ui-session`: a left navigation rail on wide screens, content-level page headers and back links on phones, safe-area padding, and the theme/Settings/app-version/reload menu. Settings has the theme, app, and account sections; the account section shows the signed-in name and Sign out.

`#/` is the Orchestra landing page and uses the shared `SessionListPane`, grouped by the `orchestra.project` label with the current project name. Active projects with no sessions remain visible; only owners and members get a per-project New session action. The list supports status grouping, ended sessions, search, shared loading/error states, and live refresh. Sand accepts label filters only as `key=value`, so Orchestra lists the person's sessions with one filtered request per active project (up to 50, in parallel) and merges the results.

## The Orchestra front door

The web app says **thread** for a conversation with the project lead (the API and the database still say lead thread). It has a fixed left sidebar: **New thread** (key N), **Inbox** with the count of the needs-you cards that are not dismissed and whose item is not done, **My threads**, and the active projects (Workspace first). Each project opens to its pages: Overview, Threads, Work and Settings (the `PROJECT_TABS` registry in `apps/orchestra-web/src/project-tabs.tsx`). The routes (`apps/orchestra-web/src/route.ts`):

| Hash | Page |
| --- | --- |
| `#/` | Start page |
| `#/inbox` | Inbox: two panes, a list (Needs you, Updates, All) and a preview with the context and the actions of the entry; keys j/k, Enter, E (done) and H (snooze until tomorrow 08:00). Done and snooze marks are kept per person in the browser (`localStorage`), and the sidebar count leaves them out |
| `#/threads` | My threads, across projects |
| `#/new-thread`, `#/new-thread/{project}` | New thread |
| `#/projects` | All projects |
| `#/projects/{id}` | The project's default page (Overview) |
| `#/projects/{id}/overview`, `/threads`, `/work`, `/settings` | One page of the project |
| `#/projects/{id}/threads/{thread}` | A thread |
| `#/projects/{id}/work/{item}` | A work item |
| `#/projects/{id}/sessions/{session}` | A session |
| `#/settings` | Personal settings |

Old links keep working: `#/new-chat` and `#/projects/{id}/chats`, `/lead`, `/leads` and `/lead/{thread}` open the new pages, and the address bar shows the new hash. `/sessions` opens Work; `/knowledge` and `/code` open the Overview. Ctrl+K lists **Create, from any page** (New work item C, New thread N, New project; the project is the current page's project, else the Workspace) and **Go to** (Inbox G I, My threads G T, Work G W). Work-state API values are unchanged; the web UI labels `in_work` as **In progress** and shows the other states as Proposed, Ready, In review, Done, and Cancelled.

### Layout

Pages sit in a centred column, so a wide screen does not stretch them; a tool page fills the main area instead. The rules:

- **Three page widths.** Reading, 760 px: the thread transcript and composer, the start page, personal settings forms, a work item's full page. List, 1120 px: My threads, project Threads, the Work list and Projects; project settings use it too, with their section nav and label column in a 1000 px box. Wide, 1600 px: the Work board and the Overview canvas. Every page header lines up with the column under it.
- **A fourth kind: tool.** A tool page has full-bleed panes, as a mail client: they fill the full height and width of the main area at any screen width, and each pane scrolls on its own. The Inbox is one: its list pane is 400 px wide next to the sidebar, and its preview takes the rest, with its content left-aligned in a reading column (at most 760 px). Below `md` one pane shows at a time.
- **Side panels take a column.** The work item flyout, the thread context column and a thread's child peek sit next to the page, which centres again in the space that is left. From 1440 px a panel never covers the page. Below that the flyout and the peek cover the right side, and the thread context column folds into the page (its steps show above the transcript).
- **A second pane from 1920 px.** There the work item flyout is a pane next to the list or board, with a divider you drag (or move with the arrow keys, Home and End). Its width is kept per person in the browser (`localStorage`, `orchestra.paneWidth.{person}`). No third pane. A thread opened from My threads or a project's Threads opens in the same pane next to the list, with Open full page and Close (Esc); the address names it (`#/threads?project={id}&thread={thread}`, `#/projects/{id}/threads?thread={thread}`), so a link opens the same pane. Below 1920 px a click opens the thread page, and a pane link opens the thread page too. In the pane the thread context column folds into the thread and the child peek covers it, as on a narrow screen.
- **The board under the flyout.** Below 1440 px, while the flyout covers the right side, the board scrolls sideways inside its own area, with room at its end so the last column can come out from under the flyout; the page itself never scrolls sideways.
- **Fewer boxes.** List rows are plain rows with a hairline between them and a hover background, not a card per row. Cards stay for real groups: board cards, Overview panels, settings sections, the start page's starters.
- **Chrome does not move between tabs; scroll containers reserve their gutter.** A project's header and tab row take one width on all its tabs, the widest of them (`projectChromeWidth`), and a tab's content keeps its own width centred on the same axis. A selected tab or switch label keeps the width of its bold form (`StableLabel`, the `label-stable` utility), and no tab changes the height of the header or the tab row. Every scroll box of page content (the main area, the Inbox panes, the thread transcript, side panels, the flyout, the sidebar) has `gutter-stable` (`scrollbar-gutter: stable`), or `gutter-stable-both` when a centred column in it lines up with a header outside it, so a page does not move sideways when its scroll bar comes or goes. An overlay scroll bar takes no room, and both are no-ops there. `apps/orchestra-web/test/scroll-gutter.test.ts` checks the scroll boxes.
- **One spacing scale and one type scale.** Spacing is 4, 8, 12, 16, 24, 32 and 48 px. Type: `type-page-title`, `type-section-title`, `type-body` and `type-meta`.

Where it lives: the widths, the breakpoints (`panel` 1440 px, `split` 1920 px) and the type classes are tokens in `packages/ui-session/src/tokens.css`. `apps/orchestra-web/src/layout-model.ts` has the same numbers (a test checks they match), which page has which width or is a tool page (`pageLayout`), and the pane width rules. `apps/orchestra-web/src/layout.tsx` has `PageColumn`, `PageHeader` with a width, and `SidePanel`, which the app shell places as a column in its main area.

## Overview canvases

The Overview page of a project (`apps/orchestra-web/src/project-overview.tsx`) shows a **canvas**: a page that each person builds from markup, an optional script and a list of the data it reads (`needs`). The design is `docs/design/overview-canvases.md`. The document (`CanvasDocument` in `packages/orchestra-contract/src/canvas.ts`) is JSON of at most **64 KiB** (`CANVAS_MAX_BYTES`, UTF-8 bytes of the JSON); the validator (`validateCanvas`) checks the size first, then the schema, the markup (`canvas-markup.ts`: no `script`, `iframe`, `object`, `embed`, `link`, `meta`, `base` or `template` tags, no `on*`, `srcdoc`, `target` or `formaction` attributes, no `javascript:` URLs, expressions without calls except the `$` helpers and without `__proto__`, `constructor` or `prototype`) and the script (exactly one `export default`, no `import`). The server checks each saved document again and refuses one that looks like it holds a secret.

The page shows the first of: the person's default canvas, the project template the person picked, the project default template, the built-in Overview (`apps/orchestra-web/src/canvas/builtin.ts`: ask the lead, my threads or everyone's, work in flight, what agents finished, the repositories). A person keeps up to 3 personal canvases per project, imports and exports `.canvas.json` files, edits the markup and the script in a code view with a preview, and saves versions (the last 50 are kept). An owner publishes a personal canvas as a template (up to 20) and picks the project default. A canvas whose code is from another person, or from a file, shows its needs and "This canvas runs code from ..." and runs only after the person says so (for each version).

**The sandbox.** Each canvas runs in `<iframe sandbox="allow-scripts" srcdoc=...>` without `allow-same-origin`, so its origin is opaque: it cannot read the Orchestra cookies, storage, tokens or DOM. The srcdoc has the CSP `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'`: no network. The frame runtime (`apps/orchestra-web/src/canvas/frame/`, built into one inline script by the `virtual:canvas-frame` Vite plugin) renders the markup with every value escaped and runs the script reactively. It talks to the page only by `postMessage` on the channel `orchestra.canvas/1` (`canvas/protocol.ts`); the page (`canvas/bridge-host.ts`) accepts a message only from the frame's own window with the origin `"null"`, and:

- runs a **query** only when it is a known read-only query (`workItems`, `workItemHistory`, `threads`, `agentRuns`, `pullRequests`, `inbox`, `repoHealth`, `memoryNotes`, `metrics.completedByAgent`), listed in the canvas's `needs`, with strict parameters (no project or user id). It runs through the API client of the person who looks at the page, so with their rights, in the project of the page (`canvas/data.ts`);
- allows four **calls**: `askLead` and `createWorkItem` open the normal dialog, filled in, and nothing is written until the person confirms; `navigate` opens an Orchestra page of the same project; `state.save` keeps a small value for the person (32 keys, 4 KiB each). Every other call is refused; a canvas cannot write data;
- limits a frame to 16 KiB a message, 60 messages a second (the third time over, it stops) and 24 queries at once, and pings it every 2 seconds while the page is visible: a frame that answers no ping for 10 seconds after the first unanswered one (a loop, too much memory) stops and shows "This canvas stopped" with Run again. A pause of the page itself (the computer slept, or a hidden tab ran its timers once a minute) starts the watchdog again, so it does not stop a frame that had no ping to answer.

`repoHealth` gives what Orchestra knows (the base branch, whether the service reached the repository, the open pull requests of active agent work); CI and deploy state are null until a query reads them from the Git host.

**Edit with the lead.** The code view of a personal canvas has an aside "Ask the lead" (`apps/orchestra-web/src/canvas/lead-edit.tsx`). A request (`POST .../canvases/{cid}/lead`, `services/orchestra-control/src/canvas-lead.ts`) starts a quick thread with the caller's project lead, titled "Canvas: {name}", or continues the open one of that person and canvas. The first prompt of the thread has, before the request, the canvas reference (`canvasLanguageReference` in `packages/orchestra-contract/src/canvas-lead.ts`: the document format, the markup rules, the helpers and actions, the script API, each query with its parameters and row fields, the components) and the current draft (or the saved document when the draft does not validate), both marked as data; the thread view shows only the request. A later request goes to the same session through the service (`LeadStore.sendPrompt`), with the document again only when it changed. The table `lead_thread_contexts` keeps the canvas of a thread and the hash of the document last sent. The lead answers with the tool `canvas_propose` (a whole document and a note): the service checks it as a save (`checkDocument`: 64 KiB, schema, markup, script, secrets) and keeps it in `canvas_proposals` for that person and canvas (the newest 10), never as a version. The lead cannot save, publish or change a canvas, and the tool refuses a thread that is not about a canvas. Only the person reads the proposals (others get 404, as for the canvas). The aside lists the open proposals (it asks again every 5 seconds while the thread is open); Open shows the diff of name, needs, markup and script against the current draft and, after "Run the preview" (the trust rule of code from another person), the preview in the same sandboxed frame. Accept makes the document the draft (Save then makes the version as for any edit); Reject closes it. A service older than this answers 404 "no such route" for the proposals; the aside then says that the service does not support it yet.

## The API

All bodies are JSON and are checked with the schemas of `@orchestra/orchestra-contract`. An error is `{ "error": { "code", "message" } }`.

| Route | Who | What |
| --- | --- | --- |
| `GET /healthz` | anyone | `{ ok, db: "ok" \| "error", version }`; 503 when the database does not answer |
| `GET /v1/version` | anyone | `{ version, api, requires }`: the deployed version, the API version and what it needs from Sand (README, "Compatibility") |
| `GET /v1/config` | anyone | the version and the sign-in mode of the web app (`entra` with the public ids, or `dev`) |
| `GET /v1/me` | signed in | the caller; creates the caller's workspace when it is missing |
| `GET /v1/projects?state=active\|archived\|all` | signed in | the projects where the caller has a role, workspace first |
| `POST /v1/projects` | signed in | `{ name, clientProjectId?, key? }`: 201 new, 200 the same project again (same client id and name), 409 `conflict` (same client id, other name or other key). `key` (`^[a-z][a-z0-9-]{1,39}$`) is the immutable key of the shared project; when absent, the server derives it from the name (lowercase, each run of other characters a `-`, `p-` before a leading digit, at most 40 characters). 409 `key_taken`: another project of the deployment has the key; 409 `name_taken`: another shared project has the name (case-insensitive, archived projects too) |
| `GET /v1/projects/{id}` | viewer | the project with the caller's role; `key` is the project key, null for a workspace (a server before keys sends none) |
| `PATCH /v1/projects/{id}` | owner | `{ name }`: rename; the key does not change. 409 `name_taken` when another shared project has the name (case-insensitive). Shared projects made before keys keep duplicate names; their keys come from the names at the migration, with `-2`, `-3` for duplicates in created order |
| `POST /v1/projects/{id}/archive` | owner | `{ reason: "owner_request" }` |
| `GET /v1/projects/{id}/members` | viewer | the members |
| `PUT /v1/projects/{id}/members/{user}` | owner | `{ role }`: add a member or change a role. `{user}` is a user id (an Entra object ID) or the sign-in name of a person who has signed in to Orchestra once |
| `DELETE /v1/projects/{id}/members/{user}` | owner | remove a member (204) |
| `PUT /v1/projects/{id}/settings/tracking-mode` | owner | `{ trackingMode: "threads" \| "simple" \| "workflow" }`: how the project tracks work (see "Settings layers"); returns the project; the same mode again changes nothing; an archived project is 409 `invalid_state` |
| `GET /v1/projects/{id}/labels` | viewer | The project's work labels `{ items: [{ id, projectId, name, color }] }`; colors are `teal` or `pink`. |
| `POST /v1/projects/{id}/labels` | owner/member | `{ name, color }`: create a project label; 201. |
| `PATCH /v1/projects/{id}/labels/{labelId}` | owner/member | `{ name, color }`: rename or recolour; items keep the label id. |
| `DELETE /v1/projects/{id}/labels/{labelId}` | owner/member | Delete a label and remove it from its items; 204. |
| `GET /v1/me/preferences` | signed in | the caller's preferences: `{ defaults, projects: { [projectId]: values } }`. Only valid values, and only projects where the caller has a role |
| `PUT /v1/me/preferences` | signed in | `{ projectId?: string \| null, values }`: set values (null clears one) in the defaults or in one project the caller sees (else 404); returns the document |
| `GET /v1/projects/{id}/memory?limit=...&before=...` | viewer | The project memory, newest first: `{ items, next }`. `limit` is 1 to 100 (default 50); give `next` as `before` for the older entries; `next` is null at the end. Each entry has `id`, `projectId`, `author`, `sessionId`, `text` and `createdAt`. An unknown `before` is 400 `invalid_input`. The project page (Overview) shows the entries. |
| `GET /v1/projects/{id}/repos` | viewer | The project's repository bindings in dispatch order. Every member may read. |
| `GET /v1/projects/{id}/repos/available` | owner | List the caller's Git-host repositories from Sand without persisting the list; each has `key`, `private`, `pushedAt`, and whether it is already bound. Requires a configured Sand connection (503 `unavailable`). |
| `POST /v1/projects/{id}/repos` | owner | `{ repo, baseBranch? }`: normalize and add a repository; 201. |
| `DELETE /v1/projects/{id}/repos/{key...}` | owner | Remove a canonical repository key (percent-encode the key as one path value); 204. |
| `GET /v1/projects/{id}/canvases` | viewer | The caller's personal canvases (with documents), the project templates (summaries), the caller's choice `{ defaultCanvasId, templateId }`, the project default template and the limits. |
| `POST /v1/projects/{id}/canvases` | viewer | `{ document, source: "editor" \| "import", clientId? }` or `{ fromTemplateId }`: a personal canvas; 201, or 200 for a known `clientId`. 409 `limit_reached` past 3; 400 `invalid_input` for a document that fails `validateCanvas` or is over 64 KiB. |
| `GET` / `PUT` / `DELETE /v1/projects/{id}/canvases/{cid}` | viewer (own canvas; templates: read by all, delete by owners) | Read with `trusted`; save `{ document, expectedVersion, source }` as the next version (409 `version_conflict`); delete (204). |
| `GET /v1/projects/{id}/canvases/{cid}/versions`, `/versions/{n}` | as the canvas | The kept versions (the last 50), one with its document. |
| `POST /v1/projects/{id}/canvases/{cid}/publish` | owner | `{ templateId? }`: publish a personal canvas as a new template, or as the next version of one; 201. |
| `POST /v1/projects/{id}/canvases/{cid}/trust` | viewer | `{ version }`: the caller runs this version of a canvas from another person or a file. |
| `POST /v1/projects/{id}/canvases/{cid}/lead` | member (own personal canvas) | `{ prompt, clientId, document? }`: ask the caller's lead about the canvas, with `document` (the draft, checked as a save) or the saved document. 201 `{ thread, created: true }` for a new quick thread (or a retry of its request), 200 `{ thread, created: false }` when the request went to the open canvas thread; 409 `invalid_state` while that thread starts; 400 for a template; 403 for a viewer; 503 without Sand. |
| `GET /v1/projects/{id}/canvases/{cid}/proposals` | viewer (own personal canvas) | `{ items, thread }`: the lead's proposals for the caller and canvas, newest first (the last 10), each `{ id, canvasId, threadId, baseVersion, note, state: open \| accepted \| rejected, document, createdAt, decidedAt }`, and the open canvas thread `{ id, state }` or null. 404 for anyone else. |
| `POST /v1/projects/{id}/canvases/{cid}/proposals/{pid}/decision` | viewer (own personal canvas) | `{ decision: "accepted" \| "rejected" }`: decide an open proposal; the same decision again is the same answer, the other one is 409 `invalid_state`. Accepting does not save. |
| `GET /v1/projects/{id}/canvases/{cid}/state`, `PUT .../state/{key}` | viewer | The caller's saved values of a canvas (`builtin` for the built-in one); `PUT` stores one JSON value (4 KiB, 32 keys); 204. |
| `PUT /v1/projects/{id}/canvases/choice` | viewer | `{ defaultCanvasId, templateId }`: the caller's default canvas and template. |
| `PUT /v1/projects/{id}/canvases/project-default` | owner | `{ templateId }`: the project default template, or null. |
| `GET /v1/projects/{id}/work-history?days=42` | viewer | The state changes of the project's work items in the last `days` (1 to 182), oldest first: `{ from, to, items, truncated }` (at most 5000, the newest kept). |
| `GET /v1/projects/{id}/metrics/completed-by-agent?days=42&bucket=week` | viewer | Work items that agent sessions submitted for review (`in_review` with cause `submitted`), counted per day or per week (weeks start Monday, UTC), empty buckets included: `{ from, to, bucket, buckets, total }`. |
| `PATCH /v1/lead/threads/{id}` | lead owner with project write access | `{ title }`: rename a chat (1 to 200 characters after trimming). |
| `PUT /v1/lead/threads/{id}/visibility` | lead owner with project write access | `{ visibility: "private" | "project" }`; workspace chats remain private. Other members can read only project-shared threads. |
| `GET /v1/projects/{id}/lead` | project owner or member | The caller's lead settings plus project defaults (`defaultKind`, `defaultThinking`, `instructions`, `projectSettingsVersion`); viewers cannot read lead settings. |
| `PUT /v1/projects/{id}/lead/settings` | project member for their own auto-start/model; owner for project defaults | Existing `{ autoStart, model, expectedVersion }` remains valid. When any new default field is present, `expectedVersion` is the project-default version and optional `expectedLeadVersion` protects the caller's personal lead settings. Optional `defaultKind`, `defaultThinking` (nullable to clear) and `instructions` (at most 4000 characters, secrets refused) save project defaults. Only an owner may update project defaults. |
| `POST /v1/projects/{id}/lead/threads` | owner or member | Existing bodies retain their behavior. Optional `kind: "quick" | "work"` and `thinking`; `work` without `workItemId` creates an item from the prompt (first line as title) and binds it. `thinking` is configured only when the started Sand session reports `config.thinking`; unsupported requests are not retained. |

## Workspaces

Each person gets one Workspace after the first successful `GET /v1/me`. Its kind is `workspace`. Existing project rows stay
`project`. The sidebar puts Workspace first. New thread selects it when no project is chosen. It has one owner.
No one can rename or archive it, add members to it, or bind an external repository to it.

Upgrade note: startup adds `projects.kind` with the default `project`. Existing rows keep that kind. The first
`GET /v1/me` after upgrade creates the workspace. No manual data migration is needed. The same migration runs on the file
store and sqliteless.

## The team agent of a project

A shared project can have one team agent from Agent Plane (`src/project-agents.ts`, `src/agentplane.ts`,
docs/design/project-agents.md). The link is active only when both sides agree: the agent's registry entry names the
project key under `orchestra.projects`, and a project owner picks the agent in project settings (section Agent).

- `GET /v1/projects/{id}/agent` (any member): `{ key, connected, agentId, current, available }`. `available` is the
  agents that name the key. `connected` is false when Agent Plane is not set up or did not answer.
- `PUT /v1/projects/{id}/agent` `{ agentId }` (owner): the agent must be in `available`; else 400. A workspace is 409
  `invalid_state`; with no Agent Plane, 503 `unavailable`. `DELETE` (owner) removes the choice. Both write audit rows
  (`project_agent.set`, `project_agent.removed`).
- Session start: a lead thread gets the agent's lead persona instructions; a delegated child and a dispatch session get
  the worker persona. Each also gets the agent's MCP servers. Orchestra sends them as Sand `instructions` and `mcp` with
  the new sandbox. The session still runs on behalf of the person. The project instructions stay in the prompt.
- Failure: when the registry no longer names the key, or Agent Plane fails, the session starts as before, with no agent
  layer. The chosen agent stays stored, and the settings page says that it is not active.

Orchestra calls Agent Plane as itself: an app-only token for `ORCHESTRA_AGENTPLANE_SCOPE` from the same credential as
the Sand token (the managed identity). The identity needs the app role `AgentPlane.Invoke`, and Agent Plane must name it
in `AGENTPLANE_ORCHESTRA_APP_ID`. Orchestra first checks that `GET /v1/version` lists the feature `orchestra.projects`.
It keeps the agents of a key for 5 minutes, and a failure for 30 seconds. Both settings (`ORCHESTRA_AGENTPLANE_URL`,
`ORCHESTRA_AGENTPLANE_SCOPE`) or neither; the deploy sets them from the profile field `agentPlane`.

Upgrade note: startup adds the table `project_agents (project_id, agent_id, updated_by, updated_at)`. No data
migration.

## Settings layers

Project settings apply to every member and only owners change them. `Project.trackingMode` (column
`projects.tracking_mode`) says how a project tracks work:

- `threads`: no work items. The web app hides Work in the sidebar and the tabs; `#/projects/{id}/work` shows a short note.
- `simple`: open or closed items, no states and no board. Done and cancelled show as closed, every other state as open.
- `workflow`: the work states and the board.

A new project (and a new workspace) starts as `simple`. Work items keep their states when the mode changes, so a move
back to `workflow` shows them where they were. The mode changes only the web app's view; the work API is the same in
each mode.

My preferences apply to one person (table `person_preferences`, one row per person, project and key; project `''` holds
the defaults). The keys and their built-in values are in `@orchestra/orchestra-contract` (`preferences.ts`): `workView`
(list), `groupBy` (status), `density` (comfortable), `threadDetail` (detailed), `startPage` (new-thread), `inboxNotify`
(questions, approvals, reviews; optional failed-runs), `showCancelled` and `showOlderDone` (off), and `focusRings`
(subtle; strong is the accessibility choice). A value applies in this
order: the project value, the person's default, the built-in value (`resolvePreferences`). The web app reads them with
`usePreferences(api, projectId)` (`apps/orchestra-web/src/use-preferences.ts`) and keeps a copy in its persisted cache.
The Work page follows the mode and `workView`, `groupBy`, `density`, `showCancelled` and `showOlderDone`; the board
options that earlier versions kept in the browser move to the person's defaults once. The thread page follows the project's
`threadDetail` (its header switch saves the project value; the transcript rows come from `transcriptRows` in
`@orchestra/ui-session`, `src/lib/detail.ts`), the thread lists follow `density`, `#/` follows `startPage` (Overview:
the Overview of the last used project), and the Inbox badge and Needs you follow `inboxNotify`. `focusRings` is read
from the person's default only (never a project value) and set as `data-focus-rings` on the document root.

Focus marks (`packages/ui-session/src/tokens.css`): one mark per control, never two. A text field or composer has no
outline of its own; its box (`field-focus`) brightens its border on `:focus-within`. Buttons, links, tabs, rows and chips
show a ring only on `:focus-visible` (keyboard), from one shared rule; a row in a clipped list adds `focus-inset`. With
`focusRings` strong, every focused control shows a 2 px ring with an offset, text field boxes included.

Upgrade note: startup adds `projects.tracking_mode` with the default `workflow`, so existing projects keep their states
and board, and creates `person_preferences`. No manual data migration is needed. The same migration runs on the file
store and sqliteless. An older web app ignores both; a newer web app on an older server reads a missing mode as
`workflow` and uses the built-in preferences.

## The rules (ported from V4)

`services/orchestra-control/src/store.ts` has the rules, each with the V4 path that it comes from.

- Roles: `owner` (admin), `member` (write), `viewer` (read) (V4 `Projects/ProjectRights.cs`, `WellKnown.cs`).
- A person with no role on a project gets `404 not_found`, the same as for a project that does not exist (V4 PRJ-1, "404 not 403"). A role that is too small gets `403 forbidden`.
- The creator of a project stays an owner, and the last owner cannot be demoted or removed: `409 last_owner` (V4 `Api/MemberRoutes.cs`).
- A project name has 1 to 80 characters and no control character; a name that looks like a secret is refused, `400 secret_detected` (V4 `ProjectsNames.cs`, `InMemoryProjects.cs` SecretMarks).
- At most 50 active projects per account; archived projects do not count (V4 PRJ-11).
- The id of a project is fixed by the tenant, the owner and the client project id, so a retry gives the same project (V4 PRJ-9).
- An archived project takes no change: `409 invalid_state` (V4 PRJ-5).
- Each change and each refusal writes an audit row in the same transaction; a row has ids and codes, never a project name (V4 PRJ-14).

Not ported yet: invites, paging of the project list (the list stops at 200), a restore of an archived project, and the V4 events.

## Project sessions

The browser and CLI project-chat flows let an owner or member create a session with their own delegated Sand token. The person's Sand model login supplies inference; Orchestra does not use a project-level inference account for this flow.

Each session has the opaque labels `orchestra.project=<projectId>` and `orchestra.work=<workItemId>`. Creation includes the project's repository bindings in their stored order and passes `baseBranch` only when a binding has an override. The landing list loads each active project with `GET /v1/sessions?label=orchestra.project=<projectId>`, joins the Orchestra work link, and listens to the person's Sand session stream for updates.

Sessions remain private to their Sand owner. A project member sees only **Your sessions**, not other members' sessions. Owners and members may create; viewers may not. Sand's person scope applies before the project-label filter, so the label does not widen visibility.

### Lead tab (Track L2)

Each project has a **Lead** tab with a project-wide thread list for owners, members and viewers, plus a fixed composer for the current person's own thread. The list shows each owner's name and provides **Mine / All** filtering. All project members can read every lead transcript, delegation and child transcript through Orchestra's sanitized transcript routes; this does not widen Sand's person-scoped session visibility. Only a thread's owner can prompt, steer, stop, approve/reject, archive or change their lead settings. Other members get a read-only view with the notice **Read-only: this lead uses <owner>'s inference**. The owner's thread uses the shared live Sand chat; other owners' transcripts are read from Orchestra, with no tool output dumps, environment or secrets.

Lead settings keep optimistic versioning. Existing clients that omit project-default fields use `expectedVersion` for their own auto-start and model; saves that include project defaults use `expectedVersion` for the shared defaults and optional `expectedLeadVersion` for the caller's personal values. The web client calls the fixed `/v1/projects/{id}/lead/*` and `/v1/lead/*` routes; delegation limits, app-only session creation, grant checks and event processing remain service responsibilities. The browser watches and prompts only the person's own lead/child sessions with their delegated Sand token. No new environment variable or Azure resource is required beyond the configured Orchestra-to-Sand connection and the person's active service grant described above.

Project defaults are stored once per project in the additive `project_lead_defaults` table (`defaultKind: quick`, `defaultThinking: medium`, empty `instructions`, version 1 for a new project). Updates compare `expectedVersion`; model and auto-start remain personal lead settings, guarded by `expectedLeadVersion` when saved alongside defaults. Lead settings in the web app remain a draft until Save, Discard resets them, and leaving with a draft opens an in-app dialog. A conflict reloads the latest values with a quiet message. `lead_threads.thinking` is an additive nullable column: it is cleared when Sand does not report `config.thinking` and retained only after the supported level is sent. Startup adds both schema changes without manual migration; old web clients omit the new fields and keep the original quick/work and personal-setting behavior.

### Work-linked person sessions

Every browser or CLI project session has a work item, but choosing one is optional. With no selection, the client first calls `POST /v1/projects/{id}/sessions/work-item` with a `clientItemId`, the prompt, and the sandbox name. Orchestra creates the item directly in `in_work` as its initial state, without a claim or a state move; its title is the trimmed first prompt line (at most 80 characters), or `Session in <sandboxName>` when there is no prompt, and its description is the prompt. The client then creates the Sand session with both project and work labels using the person's delegated Sand token, and calls `POST /v1/projects/{id}/sessions/link`. The link request can create the item too when no `workItemId` is supplied. Repeating an item-create call with the same client id does not overwrite its text; repeating a link for the same session and item is idempotent.

`POST /v1/projects/{id}/sessions/link` stores the Sand session id, sandbox name, link time, linker, and role in the additive `work_sessions` table. A Sand session id can link to at most one item; an item can have many sessions. The first is `primary`, later links are `follow-up`. Selecting an existing item is limited to `ready` work; viewers cannot create or link sessions.

Person-driven session creation and turn completion do not move work. Selecting an existing item is limited to `ready` work; linking it leaves it `ready`. A project member explicitly moves a linked, unclaimed `ready` or `in_work` item with **Move to In review** (`POST /v1/projects/{id}/work/{itemId}/review`, with `expectedVersion`). A held dispatch can instead be submitted with **Submit for review** when its current session has a recorded pull request; this links the session and its pull requests to the item. A claimed dispatch item must use its claim lifecycle. No Sand sweep updates person-session work state.

The work item page displays the Sand session's current status, model, reported repositories, and branch when the current person's delegated Sand token can read that session; these are read-only observations. If Sand does not expose the session to that person, the status and metadata are unavailable. The page shows creation, linked sessions and state transitions; the session header links to its work item, and the landing list shows the work title. Session content remains private to its Sand owner.

When a project has no repository bindings, the shared session builder sends `repos: []`; Sand creates the sandbox with an empty folder, where the person can install tools.

### Work-item dispatch sessions

A member must select **Start session** on the page of one ready work item; the dispatcher sweep does not pick up ready work. After that manual action, the Orchestra server creates the Sand session with its app-only service token and `x-sand-on-behalf-of` set to the requester. This differs from the delegated-token browser project-chat flow. A failed manually started dispatch can be retried automatically under the configured retry limit. There is no project-level inference account. The work-item path does not currently use the person's delegated Sand token.

## Project sessions from the sand CLI

Orchestra project-session operations are a command group in the single `sand` CLI; there is no separate `orchestra` CLI. Configure Orchestra in `~/.sand/config.json` under `orchestra` or run `sand config set orchestra.url https://orchestra.example.test` and `sand config set orchestra.scope api://<Orchestra API client ID>/user_impersonation`. `ORCHESTRA_URL` and `ORCHESTRA_SCOPE` override those values; `ORCHESTRA_TOKEN` can supply an Orchestra API token. Sign in to Sand with `sand signin` (or `sand signin --device`), and sign in to Azure CLI with `az login` for the delegated Orchestra API token. There is no separate Sand scope or token configuration: the CLI uses its existing Sand configuration and sign-in.

Before use, an Entra operator must pre-authorize the Azure CLI public client `04b07795-8ddb-461a-bbee-02f9e1bf7b46` for the Orchestra API delegated scope, and grant tenant consent if required. The upgrade note records this operator step.

Commands:

```sh
sand project list [--json]
sand project repos <project-name|id> [--json]
sand project sessions [<project-name|id>] [--json]
sand projects [--json] # alias for sand project list
sand new <name> --project <project-name|id> [--work <item-id>] [--model provider/model] [--backend azure] [--prompt "..."] [--prompt-file path] [--json]
```

`sand new --project` creates a private session for an owner or member of an active project, using its repositories and both the `orchestra.project=<id>` and `orchestra.work=<id>` labels. Without `--work`, Orchestra creates an item directly in `in_work`; with `--work`, the CLI requires a ready item and linking does not change its state. Session results never move work automatically. The session remains private to its Sand owner; project labels do not widen visibility. Project listing, repositories, and sessions use the Orchestra API through the configured project command group.

Coordinator flow: run `sand new <name> --project <project-name|id>`, then `sand wait <name>` and `sand result <name>`. The agent pushes its feature branch and opens a PR. The `sand` CLI adopts the API-created Azure sandbox for the follow-up commands; configure the CLI for the same Sand control plane. Project sessions remain visible only to their owner.

The Orchestra API and web app remain separate from Sand. The `sand` CLI is an API client; it does not bundle or import Orchestra server or web code.

## Sandboxes (plain Sand sessions)

Orchestra's **Sandboxes** page lists the signed-in person's Sand sessions without the `orchestra.project` label. The web app reads the person's session list through Sand's public API and filters on the returned opaque labels; it does not ask Orchestra's service identity to proxy session data.

**New sandbox** creates a cloud chat session through the person's delegated Sand token, using the configured backend, OMP, and the person's default model. Its request has `repos: []`, no `project`, and no labels, so it remains a plain Sand session and is not grouped under an Orchestra project. When Sand web is configured, each row links there to open the session. No new Azure resource or service permission is required beyond the existing delegated Sand connection and cloud backend.

## Agent channel (Track B2)

The offline agent intent channel (the `orchestra-intent` command, transcript scanning, and `POST /v1/projects/{id}/agent-intents`) was removed; the agent tools below replace it. Its tables `agent_intents`, `lead_intents`, and `lead_item_receipts` were exported to the archive and dropped in 5.1.0 (see "Dropped tables and the archive").

## Agent tools (MCP through the Sand relay)

An agent in a sandbox that Orchestra started calls Orchestra tools over MCP. The agent talks to Sand; Sand's relay forwards the call to `POST /sand-relay/mcp` with an app token of Sand's managed identity and the headers `x-sand-user` (the person), `x-sand-session`, `x-sand-sandbox`, `x-sand-labels` (the session labels as JSON) and `x-sand-request-id`. No Orchestra token is in the sandbox.

**The relay token** (`src/auth.ts`, `SandRelayAuth`). The token must have the tenant, the relay audience, Sand's identity as `azp` or `appid`, the app role `Orchestra.SandRelay`, and be an app token. Entra sends `idtyp` only as an optional claim of the resource app: with `idtyp`, it must be `app`; without it, the token must have no `scp` and its `oid` must equal its `sub` (the token of a managed identity). The Orchestra API app needs no optional claim.

**Capabilities** (`agent_capabilities`, `src/capabilities.ts`). Before each Sand create call Orchestra writes one row: a lead thread (kind `lead`), a delegated child (`child`), or a dispatch try (`dispatch`). The row has the project, the person, the thread and work item (none for the lead of a quick thread), and the Sand client request id of the try, so a retry of a dispatch gets a new capability and the old try is revoked (`replaced`). A call finds its row by the `orchestra.*` labels (`orchestra.delegation`, else `orchestra.dispatch`, else `orchestra.thread`; `orchestra.project` must match). The person of the row must be `x-sand-user`. The first call pins `x-sand-session` (Orchestra also pins the session when Sand answers the create call); later calls from another session are refused. Pinning links the session to its work item (`agent_work_links`). A lead capability lasts 24 hours from the last thread activity (a Sand event of the thread or a tool call); a child or dispatch capability lasts 12 hours. A revoke is final. Revokes: thread archive (the lead and its children), delegation stop, reject or end, dispatch end, project archive, and the Sand events of the pinned session: `session.deleted`, `sandbox.lost` and `session.stopped` for a child or dispatch, and `session.deleted` only for a lead. A lead keeps its capability when Sand pauses its session, marks it failed or loses its sandbox, because the person can continue the thread in the same Sand session.

**The endpoint** (`src/mcp.ts`). Stateless MCP over JSON-RPC 2.0 with JSON answers only (no SSE, no MCP session): `initialize`, `notifications/initialized` (202), `ping`, `tools/list`, `tools/call`. GET and other methods get 405. `tools/list` shows the tools of the capability kind:

| Tool | Kinds | Write |
|---|---|---|
| `work_create` | all (a lead: proposed only) | yes |
| `work_update` (title/description, or `in_work` / `in_review`) | all | yes |
| `work_comment` | all | yes |
| `work_get` | all | no |
| `work_list` (`state` one or a list, `query` in the title, `limit` 1 to 200, default 50, `cursor`; the session's own project, newest change first, no brief) | lead | no |
| `memory_add` | all | yes |
| `memory_list` (`limit` 1 to 50, default 20; `before`) | all | no |
| `lead_delegate`, `lead_steer`, `thread_rename` | lead | yes |
| `lead_delegation_get` | lead | no |
| `canvas_propose` (`{ clientId, document, note? }`; a canvas thread only) | lead | yes |

The schemas are in `packages/orchestra-contract/src/agent-tools.ts`; `inputSchema` comes from zod's `toJSONSchema`. Work tools act only on items linked to the session (its own item, items it created, and for a lead the items of its children). Every call checks the relay token, that the person is admitted, the capability, the project role (write tools need owner or member of an active project) and the secret marks of all string arguments. Write tools take a `clientId`; `agent_tool_receipts` (key capability and clientId) keeps a hash of the tool and its arguments and the result. A retry returns the stored result; the same clientId with other arguments is `conflict`; a failed call can be tried again. A tool error is a result with `isError: true` and `structuredContent: {code, message}`. A bad relay token is HTTP 401; a person who is not admitted or a session without a live capability is HTTP 403 with the reason in `error.data.code` (`missing_labels`, `no_capability`, `revoked`, `expired`, `wrong_person`, `wrong_session`, `forbidden`).


The item-returning work tools add the optional work-item metadata to their existing results: `labels`, `sponsorUserId` and `agentAssignee`. `work_list` includes those fields on each row; it adds no new tool or required argument.

**Sign-in of the relay** (`SandRelayAuth` in `src/auth.ts`). The token must have the issuer of the configured tenant (v1 or v2), `tid` of that tenant, `aud` = `ORCHESTRA_SAND_RELAY_AUDIENCE` (the GUID or `api://` form), `azp` or `appid` = `ORCHESTRA_SAND_RELAY_CALLER`, `idtyp` = `app`, and the app role `Orchestra.SandRelay` in `roles`. It names no person. The person sign-in on `/v1` refuses it (it has no `scp`). The endpoint is off (404) unless the settings are given:

- `ORCHESTRA_SAND_RELAY_AUDIENCE`: the audience of the relay token, the app ID (or `api://` URI) of the app registration that defines the role.
- `ORCHESTRA_SAND_RELAY_CALLER`: the application (client) ID of Sand's managed identity.
- `ORCHESTRA_SAND_RELAY_TENANT_ID`: the tenant (default `ORCHESTRA_ENTRA_TENANT_ID`; required with the dev sign-in).

Both of the first two or neither. The deploy sets them from the profile fields `sand.relayAudience` and `sand.relayCaller` (both or neither; see Deploy). Operator set-up: on the audience app registration (the `Orchestra` API registration works), add an app role `Orchestra.SandRelay` with allowed member type Application, and assign it to Sand's managed identity (an app role assignment on the service principal). Sand's relay is set to request a token for that audience. The person of each call must still be in `ORCHESTRA_ALLOWED_USERS`.

Work comments use `GET /v1/projects/{id}/work/{itemId}/comments` for chronological agent and person comments; its optional `canComment` is true only for active project owners and members, and is absent on older servers. `POST` to the same route accepts `{ clientCommentId, text }` (1–4000 trimmed characters, secret checks); the same person, project and client id returns the same comment, and a different item or text conflicts. Person comments are stored additively in `person_work_comments`; they keep the legacy string `sessionId` empty and add optional `authorKind: "person"` (agent comments return `authorKind: "agent"`). Other active project members see person comments in `GET /v1/updates` as `work_comment` updates. Project memory entries (`memory_add`) are stored in `project_memory_entries`. `GET /v1/projects/{id}/memory` and the tool `memory_list` read them, newest first; the project page shows them under **Project memory**. The lead role prompt tells the lead to read the memory with `memory_list` before it plans.

Proposed items never auto-promote. Claims linked to an agent session do not lapse; a person can promote proposed work or release a claim. The sweep lapses unlinked claims and records pickup/review timeouts.

## Work items (slice 5, G2 labels and assignees)

Work belongs to one project. Queue order is priority (lower first), creation time, then id. An item with an open dependency cannot be claimed; dependencies are open until the target is `done`.

| State | Owner and next move | Limit |
| --- | --- | --- |
| `proposed` | Member promotes to `ready`, or cancels | Stays proposed until a person promotes it; `return_limit` parked items wait for a person |
| `ready` | Queue; a member caller claims to `in_work`, links a person session without changing state, or cancels | Pickup timeout after 24 hours creates a needs-you card; state stays ready |
| `in_work` | A claimed session submits/releases through its claim; a person-created session item has no claim; a person may move linked unclaimed work to review or cancel | Unlinked claims expire after 30 minutes and return to ready; agent-linked claims wait for a person/session; person-created items have no claim deadline |
| `in_review` | Member completes to `done`, returns to `ready` (or parks at the return limit), or cancels | Review timeout after 24 hours creates a needs-you card; state stays in review |
| `done` | Final; the UI action is **Done (on production)**, and only a person may use it after the change is on production | None
| `cancelled` | Final | None |

Owners and members can read, create, update, manage dependencies, promote, cancel, claim, renew, release, submit, return, and complete work. Viewers can read work and the queue but cannot change them. Only an owner can set `work_return_limit` (1–10, default 3). The claim operations carry an opaque `sessionId`; each claim lasts 30 minutes. A missing project membership is `404 not_found`; a viewer trying a write gets `403 forbidden`.
Project work labels are project-owned, named records with a `teal` or `pink` tag color. An item response includes `labels: [{ id, projectId, name, color }]`, `sponsorUserId` (a project member id or null), and `agentAssignee` (a free-text agent/profile name or null). These response fields are optional in the shared contract so a new web build parses an older service; it probes the labels route and hides metadata controls when that route is missing. Label and assignment fields in create and update bodies are optional, so older clients keep their existing behavior. Item updates remain member-only and require the current `expectedVersion`; sponsors must be project members and text that looks like a secret is refused.

| Route | What it does |
| --- | --- |
| `GET /v1/projects/{id}/work?state=...` | List project work, optionally by state; item responses add `labels`, `sponsorUserId` and `agentAssignee`. |
| `POST /v1/projects/{id}/work` | Create; `clientItemId` makes a retry idempotent; optional `labelIds`, `sponsorUserId` and `agentAssignee` add metadata. |
| `GET` / `PATCH /v1/projects/{id}/work/{itemId}` | Read details / update title, description, priority and optional `labelIds`, `sponsorUserId`, `agentAssignee` by `expectedVersion`; omitted fields retain their existing behavior. |
| `POST .../{itemId}/promote`, `/cancel`, `/complete`, `/return`, `/review` | Explicit person moves; `/review` requires a linked session and `expectedVersion` |
| `POST .../{itemId}/record` | Record work done outside Orchestra: `{ expectedVersion, pullRequests, note? }` (1–20 GitHub pull request addresses `https://github.com/<owner>/<repo>/pull/<n>`, note up to 2000 characters). From `proposed`, `ready`, `in_review`, or `in_work` with no live claim; not while a dispatch of the item is open (`409 invalid_transition`). The item moves to `done` (cause `recorded`) with `submission.kind: "external"`, `ref` the caller, and the pull requests (table `work_submission_pull_requests`); dependents unblock as after `/complete`. The note becomes a comment of the caller |
| `GET` / `POST /v1/projects/{id}/work/{itemId}/comments` | Read comments in time order; active owners and members may add `{ clientCommentId, text }` (1–4000 characters), idempotent per person and project; other members receive Inbox updates |
| `POST .../{itemId}/dependencies`, `DELETE .../{itemId}/dependencies/{dependsOnId}` | Add or remove a same-project dependency (50 maximum, no cycles) |
| `POST .../{itemId}/claim`, `/claim/renew`, `/claim/release`, `/submit` | Claim lifecycle; claim calls include session id and claim number |
| `GET /v1/projects/{id}/queue/next?count=...` | Return ready, unblocked items in queue order |
| `GET /v1/updates?limit=` | The caller's updates of the last 14 days, newest first (limit 1 to 200, default 50): `work_done` (an item of a project of the caller is done), `work_comment` (another member commented on an item), `run_done` and `run_failed` (a dispatch that the caller started is submitted for review, or failed to start or waits for a retry), `child_done` and `child_failed` (a child of the caller's own lead thread ended). Each has the item, the thread, the session and the pull requests that Orchestra knows. A web app reads 404 from an older service as "no updates"
| `GET /v1/needs-you` | List the cards of the caller's projects: `return_limit` (parked at the return limit), `timed_out` (pickup or review), `dispatch_held` and `sand_grant` (a held dispatch), `dispatch_question` (the agent of a dispatch that the caller started waits for an answer in Sand), and `lead_question` (the caller's lead or one of its running children waits for an answer in Sand; `itemId` is null for the lead of a quick thread) |
| `GET` / `PUT /v1/projects/{id}/settings/work-return-limit` | Read or set the owner-controlled return limit |

The cause of a promote tells who promoted the item: `person_promoted` (a person, with the web app or `POST .../promote`), `lead_promoted` (Orchestra, for the item of a lead thread or of a delegated child), or `session_promoted` (a worker session, with the agent tool `work_create`). In 5.5.0 and earlier, each promote had the cause `lead_promoted`, also a promote by a person; thus the web app shows `lead_promoted` as "promoted for a lead or by a person".

The sweep lapses claims and records pickup/review timeouts; proposed items never auto-promote. Every state move has an append-only transition and audit row in the same transaction. The additive `work_sessions` table records links; no session-result status is stored or written back to work.

## Dispatch (slice 7)

Each project has owner-managed dispatch settings: pickup is manual only, live session cap (1–10, default 2), automatic retry limit (0–10, default 1), backoff start (default 2 minutes, doubles for each retry), and start limit (default 2 minutes). A member starts one ready item from its page; the dispatcher sweep does not pick up ready work. A legacy stored `auto` value is treated as manual and retained, and settings `PUT` rejects a new `auto` value with HTTP 400 (`automatic pickup is no longer supported; use manual`). A held dispatch is skipped. Only one unsettled dispatch can exist for an item.

The states are `requested` (waiting for Sand to start and work to be claimed), `active` (Sand session and claim live), `retry_wait` (claim released until `nextAt`), `held` (a person must decide), and `settled` (`submitted`, `cancelled`, or `start_failed`). The dispatcher renews an active work claim. A session that misses the start limit settles `start_failed` and leaves the item ready. Canceling a work item settles its dispatch and interrupts the Sand session.

| Sand result | Work and dispatch result |
| --- | --- |
| Prompt completes (`done`) | Submit the item for review (`in_review`); settled `submitted`, with the Sand session ID as the report reference and the branch rule of the session (see below). |
| Person interrupts or cancels | Release the claim; settled `cancelled`. |
| The session reaches its Sand limit: `prompt.interrupted` or `session.ended` with `deadline` or `turn_limit` | Release the claim (the item is ready again); `held` with `deadline` or `turn_limit`, plus a `dispatch_held` needs-you card. No automatic retry: a new try reaches the same limit. |
| `session_timeout`, `turn_timeout`, `finish_timeout`, `sandbox_lost`, `boot_timeout`, `start_timeout` | Release the claim; `retry_wait` with exponential backoff while automatic retries remain. Otherwise hold. |
| `harness_error`, `bad_env`, `protocol_mismatch`, or any unknown failure code | Release the claim; `held`. |
| Sand refuses create because the person has not granted Orchestra | `held` with `no_grant`, plus a `sand_grant` needs-you card. |
| Sand refuses create with another 4xx (not 408 or 429), for example `403 not_allowed` or `400 policy_required` | `held` with `sand_<code>`, plus a `dispatch_held` needs-you card. |
| Network failure | No dispatch settlement; a later sweep retries the same request. |

When a held dispatch's current session has a recorded pull request, a project member can submit it with `POST .../dispatch/submit` and `expectedVersion`. In one transaction Orchestra moves the item to `in_review`, records the session ID and its pull requests as the submission, and settles the dispatch as `submitted`. The run keeps its original Sand end code.

Each Sand create call (a dispatch try, a lead thread and a delegated child) sends a session policy (Sand S7, Sand 0.32.0 or later) and `questions: { route: "human" }`. A dispatch try and a delegated child also send `limits: { timeoutSeconds: 43200 }` (Sand 0.23.0 or later): 12 hours, the lifetime of their agent tool capability. Sand ends the session at that time. A lead thread has no limit. Orchestra sends no `maxTurns`, because no dispatch setting fits it; a `turn_limit` end is mapped all the same.

| Session | `policy` |
| --- | --- |
| Dispatch try, delegated child | `git: "push-branch"`, `branchPrefix: "orchestra/<work item id>/"`, `pullRequest: "draft"`, `repositories`: the project repositories |
| Lead thread | `git: "read"`, `pullRequest: "none"`, `repositories`: the project repositories |
| Any session of a project with no repository | `git: "none"`, `repositories: []` |

The prompt of a worker session names its branch prefix and says it can open only a draft pull request (`draft: true`). Sand refuses a push outside the prefix, a non-draft pull request, a merge of a pull request, and a repository that is not in the policy. With `route: "human"` a question of the agent goes to the person who started the work, in Sand; Orchestra does not answer questions.

**Submission branch rule** (`session_branches`). When Sand answers the create call of a dispatch try with `git: "push-branch"`, Orchestra writes the `branchPrefix` and the `repositories` of the policy for that session. The submission of the item (`GET /v1/projects/{id}/work/{itemId}` and the list `GET /v1/projects/{id}/work`) gives `submission.branch: { prefix, repositories }`, or `null` for a session with no repository and for a submission from 5.5.0 and earlier. The item page and the **In review** card show, for each repository, a link to its pull requests: on GitHub the search `is:pr head:<prefix>` (GitHub finds the branches that start with the prefix), on Azure DevOps the pull request list of the repository (no branch filter), on another host no link. The web app shows these links only when the submission has no pull request (see below): Sand 0.35.0 and older do not report the pull request of a session, and Sand does not see a pull request that was not opened through its relay.

**Pull requests of a session** (`session_pull_requests`, `src/sand-pull-requests.ts`; Sand: the release after 0.35.0). Sand records each pull request that a session opens, from the answer of the Git host to a create tool call through its relay, never from the text of the agent (Sand `docs/git.md`, "The pull requests of a session"). Orchestra reads them from two places: the feed row `pull_request.opened` (with `include=pull_requests`), once for each session, repository and number; and `session.pullRequests` of `GET /v1/sessions/<id>` when Orchestra polls a dispatch session. Orchestra keeps one row for each session, repository and number, for a dispatch try, a lead session or a child session (from the `orchestra.*` labels of the row). A later value replaces `head`, `base` and `draft`, but a null value does not replace a known value. Orchestra keeps an entry only when its address is `https:` with no user name or password, and when it has a host, a repository and a number; else it ignores the entry. A row of a session that is not of Orchestra changes nothing. The submission of the item gives `submission.pullRequests: [{ url, repository, number, head, base, draft }]` (the pull requests of the session of the submission, oldest first); `GET /v1/projects/{id}/work/{item}/dispatch` gives `pullRequests` of the sessions of all its tries; `GET /v1/lead/threads/{tid}`, `GET /v1/lead/delegations/{did}` and the lead tool `lead_delegation_get` give `pullRequests` for each child. A `timed_out` needs-you card with the reason `review` has the `submission` of its item. The item page, the **In review** card, the **Review overdue** card of **Needs you** and the child card of a lead thread show a link to each pull request. The web app checks again that the address is `https:` before it makes a link. With no pull request, the web app shows the links of the branch rule (above). Sand 0.35.0 and older ignore `include=pull_requests` and give no `pullRequests`: then each list is empty.

**Open requests** (`sand_requests`, `src/sand-requests.ts`). The feed rows `request.opened`, `request.answered`, `request.canceled`, `request.escalated` and `session.parked` (Sand 0.33.0 or later) give the id and the kind (`permission`, `question`, `choice` or `plan`) of each request of an agent, never its text. Orchestra keeps one row for each open request of a dispatch try, a lead session or a child session. The answer or the cancel deletes the row. The end of a prompt (Sand cancels the open requests at the end of a turn) and the end of the session (`session.ended`, `session.deleted`, a failed `session.stopped`, `sandbox.lost`) delete all the rows of the session. `GET /v1/projects/{id}/work/{item}/dispatch` gives `openRequests` for an active dispatch; `GET /v1/lead/threads/{tid}` gives `openRequests` for an open thread and for each running child; `GET /v1/lead/delegations/{did}` gives them for a running child. Each open request has `requestId`, `kind`, `openedAt`, `escalated` and `parked`. The item page shows **Waiting for your answer** with a link to the session in the Sand web app (`ORCHESTRA_SAND_WEB_URL`). Only the person who started the session can answer (route `human`), so only that person gets the needs-you card. A Sand older than 0.33.0 ignores `include=requests` and gives no request rows: then Orchestra shows no open requests, and the rest of the feed works as before.

Project routes: `GET /v1/projects/{id}/dispatches` (the summaries; with `?detail=1&limit=N` the detail, runs, open requests and pull requests, of the open dispatches and then the most recently changed settled ones, at most `limit`, default 50, up to 200), `GET /v1/projects/{id}/work/{item}/dispatch`, `POST .../dispatch`, `POST .../dispatch/resume`, `POST .../dispatch/submit` (with `expectedVersion`), `POST .../dispatch/cancel`, and `GET` / `PUT /v1/projects/{id}/settings/dispatch`. The settings `PUT` is owner-only and uses `expectedVersion`. Held dispatches appear in `GET /v1/needs-you`; when the current session has a recorded pull request, the card offers **Submit for review** to project members.

The service consumes Sand's app-only global `GET /v1/events?after=<number>&wait=<seconds>&include=requests,pull_requests` feed (without a label filter or on-behalf-of header), then routes events locally by `labels.orchestra.dispatch`. It uses one durable cursor because the feed cursor is global; independent per-dispatch filtered requests could skip other dispatches' events. Each handled cursor is advanced in the same database transaction as its dispatch settlement, so a restart resumes safely. If Sand reports `cursor_expired`, Orchestra polls active sessions once and resumes at Sand's latest cursor, but keeps the cursor pinned if any recovery poll fails. Polling also runs immediately after a dispatch becomes active (covering terminal events seen while it was requested) and every five minutes for every active session. Feed errors do not apply partial event batches, and failed polls leave dispatch state unchanged; the consumer backs off feed retries from one to 30 seconds.

The Sand API URL, service token scope, web scope and optional web link are public runtime configuration: `ORCHESTRA_SAND_URL`, `ORCHESTRA_SAND_SCOPE`, `ORCHESTRA_SAND_USER_SCOPE`, and `ORCHESTRA_SAND_WEB_URL`. `ORCHESTRA_SAND_BACKEND` and `ORCHESTRA_SAND_HARNESS` default to `azure` and `omp`. Service authentication uses either `ORCHESTRA_SAND_TENANT_ID`, `ORCHESTRA_SAND_CLIENT_ID`, `ORCHESTRA_SAND_CLIENT_SECRET`, or a managed identity (optionally `ORCHESTRA_SAND_MANAGED_IDENTITY_CLIENT_ID`). No Sand URL means dispatch is disabled. The service calls Sand in app mode with the `Sand.Service` role; session calls use `x-sand-on-behalf-of` set to the recorded requester, while feed reads do not.

A configured Sand URL and service scope also enable repository checks on add, independently of dispatch pickup. Orchestra calls Sand in app mode with `x-sand-on-behalf-of` set to the owner adding the repository; Sand applies that person's service grant and Git access.

Operators allow the Orchestra service app in Sand's `SAND_SERVICES` (mode `app`) and assign its service principal the Sand API role `Sand.Service`. A person grants Orchestra in sand web under **Settings → Services**, or in the CLI with `sand services grant orchestra`. The app-only service can create/read/interrupt only its own sessions and only while that person's grant is active. The web app separately obtains the person's own Sand API token using `ORCHESTRA_SAND_USER_SCOPE`; the Sand web URL is used when direct session viewing is not configured. Sand must allow the Orchestra web origin for the browser's authenticated cross-origin API and stream requests. See the Sand repository (nquandt/sand), `docs/service-callers.md` and `docs/control-plane.md`, “Session labels”.

For `scripts/deploy-orchestra.ts`, add an optional `sand` object to the existing profile. `url`, `scope`, and `userScope` are required; `webUrl` is optional and defaults to `url`. Use HTTPS URLs, the app-only resource scope ending in `/.default`, and the delegated user scope on the same Sand API. When enabled the deploy sets `ORCHESTRA_SAND_URL`, `ORCHESTRA_SAND_SCOPE`, `ORCHESTRA_SAND_USER_SCOPE`, `ORCHESTRA_SAND_WEB_URL`, and `ORCHESTRA_SAND_MANAGED_IDENTITY_CLIENT_ID` from the existing `<prefix>-id` identity. No client secret is stored or emitted. `webClientId` defaults to `entraApiClientId`. The service caller is the managed identity `<prefix>-id` (its client ID goes in Sand's `services`); the browser app sends delegated Sand tokens as a person client (its client ID goes in Sand's `personClients`).

The deploy prints (but does not run) the Entra commands to assign Sand's `Sand.Service` app role to the service principal object ID of `<prefix>-id`, add the delegated scope to the Orchestra web app, and grant tenant admin consent. Sand's API app registration must define the enabled `Sand.Service` app role with allowed member type `Application`; `scripts/deploy-control.ts` adds it without replacing other roles. A profile that explicitly reuses existing registration IDs does not create registrations. After deploying Sand, include the client ID of the managed identity `<prefix>-id` in Sand's `services` profile with mode `app` (the app-only token of that identity is the service caller), include the Orchestra web client ID in `personClients`, and add the Orchestra web origin to `webOrigins`. Sand's deploy always includes its own CLI and web client IDs in `SAND_PERSON_CLIENTS`. The person must still grant Orchestra in Sand **Settings → Services**. See `docs/service-callers.md` and `docs/deploy-new-tenant.md` in the Sand repository.

## Repositories (slice 8c)

A project binds at most 20 repositories, matching Sand's `MAX_REPOS`. The key is unique within a project and list order is the order bindings were added. `@orchestra/repo-key` is the single normalizer used by Sand and Orchestra: it accepts `owner/name`, GitHub remote URLs, Azure DevOps URLs, and the other remote forms that Sand already recognizes. It stores a canonical key only; URL scheme, user name, password, token, port, query, fragment, and `.git` are not retained.

Any project member may list repositories. Only an owner may add or remove one, matching V4 `git.admin` and the V5 project-admin role. A binding stores the optional base-branch override, the Git host's default branch when checked, a verified flag, order, the adding user's object ID, and the add time.

When Orchestra has the Sand API URL and service scope configured (the same connection used for dispatch), adding a repository calls Sand's `GET /v1/repositories/check?repo=<key-or-url>` as the owner who adds it. Sand checks through that person's existing Git login; it creates and returns no credential. Missing Git login is `409 git_login_missing` with a sign-in instruction, an inaccessible repository is `422 repo_unreachable`, and a Git host failure is `502 host_unavailable`; none of those refusals stores the binding. A successful check stores the reported default branch and `verified: true`.

The owner-only `GET /v1/projects/{id}/repos/available` calls Sand's `GET /v1/repositories` with `x-sand-on-behalf-of` set to the caller. It returns the caller's Git login and host plus available repository keys, privacy, push time, and a case-insensitive bound marker. The list is not stored. A missing Sand connection returns 503 `unavailable`; Sand 403 returns a sanitized `forbidden` grant message, and other Sand failures (including 409/502) return sanitized 502 `host_unavailable`. The owner check happens before the Sand call. Sand response data is validated before use; credentials and upstream error details are never returned.

`baseBranch` remains a person-supplied override: an empty or omitted value is stored as no override, and Sand chooses the repository default at dispatch. Without a configured Sand connection, Orchestra stores the binding as unverified with no default branch and returns `verified: false`. The repository list shows the stored default branch and verification state. Orchestra stores no Git credential or token; dispatch passes bindings in project order to `CreateSessionBody.repos`.

The additive `project_repos` table and the appended schema statements store repository bindings, `default_branch`, and `verified`. Add and remove audit rows contain the canonical repo key and caller ID, never the submitted URL or Git credentials.

## Wake pings and reconcile (5.1.0)

Container Apps scales Orchestra and Sand on inbound HTTP, to zero after 300 s with no request. Orchestra's own timers (the 60 s sweep, the Sand event feed) do not keep it or Sand awake, and they stop while Orchestra sleeps. Orchestra 5.1.0 handles both sides (`docs/design/orchestra-6.md` sections 9.2 and 9.3):

- **Wake pings** (`services/orchestra-control/src/wake.ts`, a copy of Agent Plane's rule). At process start, one `GET <ORCHESTRA_SAND_URL>/healthz` (no auth, no body, 60 s time-out, never an error for a caller). After that, a person's signed-in request sends a ping at once when the last one is 240 s old or more, and every 240 s a ping goes while a person's request is at most 600 s old or a dispatch is `requested` or `active` with a change in the last 30 minutes. Else no ping, and Sand scales to zero. Each round writes a log line `orchestra-control: wake (start|activity|keepalive): sand <status> in <ms> ms` and a row in `wake_state` (the last ping, the last answer). The target is the Sand URL that the deploy sets from the profile's `sand.url`; `ORCHESTRA_WAKE=off` turns the pings off. `ORCHESTRA_WAKE_INTERVAL_SECONDS` (240), `ORCHESTRA_WAKE_IDLE_SECONDS` (600), `ORCHESTRA_WAKE_TIMEOUT_SECONDS` (60) and `ORCHESTRA_WAKE_RUN_SECONDS` (1800) change the times.
- **Reconcile on wake** (`src/reconcile.ts`). At start: the item time-outs (`WorkStore.sweep`) and the dispatches (`DispatchStore.reconcile`: due retries, start limits, pending stops, and the state of each active dispatch read from Sand).
- **Reconcile on read.** Before a person's `GET /v1/needs-you`, `GET /v1/projects/{id}/work...` or `GET /v1/projects/{id}/dispatches`, at most once in 15 s: the item time-outs before the answer, the Sand part in the background (a cold Sand can need half a minute; its result shows at the next read). A failure is logged and never given to the reader.

So a result can wait until the next inbound request, but it is not lost.

## Dropped tables and the archive

A table is dropped only by a numbered step that first exports its rows (`services/orchestra-control/src/archive.ts`). In one write transaction the step writes the rows as JSON lines to the archive, reads the blob back and checks that its line count is the row count, then drops the table and writes a row in `migrations` (id `<version>:drop:<table>`, with the row count and the blob address). A failed write or a wrong count keeps the table and records nothing; the step runs again at the next 60 s sweep. A recorded step never runs again. A store without the table (a new one) records the step with 0 rows and no blob.

5.1.0 drops `agent_intents`, `lead_intents` and `lead_item_receipts` (unused since the intent channel was removed). The archive:

- A deploy: the container `archive` of the store's storage account (`<prefix>st<hash>` in `rg-orchestra`), one blob per table and version: `5.1.0/agent_intents.jsonl`, `5.1.0/lead_intents.jsonl`, `5.1.0/lead_item_receipts.jsonl`. The deploy makes the container (`ORCHESTRA_ARCHIVE_CONTAINER`, default `archive`); the service identity writes with its "Storage Blob Data Contributor" role.
- A local SQLite file without a replica: the folder `archive/` next to the file, or `ORCHESTRA_ARCHIVE_DIR`.
- A memory database: no archive; the tables are kept and a log line says so.

The log at start says what was done: `orchestra-control: table <name>: <n> rows exported to <address>, then dropped`.

## Sign-in

- `entra` (the default): one Entra sign-in gives the Orchestra API token. `EntraSignIn.tokenFor` silently reuses its refresh token for the person's Sand API token; the separate “Sign in to Sand” redirect is only a fallback when Entra requires interaction or consent. That fallback needs the Orchestra web app registration to have the configured delegated Sand scope (commonly `sand.use`) with tenant admin consent; the deployment step below documents the operator setup.
- `dev`: for a local test only. `ORCHESTRA_DEV_AUTH=1` turns it on; the token `dev:<user id>` signs in as that user (tenant `dev`, sign-in name `<user id>@dev.local`). It is off by default, and the service refuses to start with it when `ORCHESTRA_PRODUCTION=1` is set (the image sets it).

The settings are in `services/orchestra-control/src/config.ts`.

## Run it locally

```sh
bun install
# The service, with the dev sign-in and a SQLite file (port 8090):
ORCHESTRA_DEV_AUTH=1 ORCHESTRA_DB=.orchestra/dev.db bun services/orchestra-control/src/main.ts
# The web app with hot reload (port 5190, http://localhost:5190/app/). It sends /v1 and /healthz to the service:
cd apps/orchestra-web && bunx vite
```

Sign in with any user id (for example `alice`). To add a second person by sign-in name, sign in once as that person (for example `bob`, then add `bob@dev.local`).

Or build the web app (`cd apps/orchestra-web && bun run build`): the service then serves it at `http://localhost:8090/app/`.

Without `ORCHESTRA_SAND_URL` the local service has projects, members, repositories (not checked: `verified` is false) and work items. It cannot start a dispatch or a lead thread (`503 unavailable`), and the item page says that there is no Sand connection. With the dev sign-in, the web app makes a project "Orchestra demo" when the person has no project, and shows demo sessions of that project from an in-memory Sand (`apps/orchestra-web/src/dev-sand.ts`) on the **Sessions** tab. The dispatch and lead tests use a fake Sand (`services/orchestra-control/test/relay-fixture.ts`).

Tests: `bun test` (all), or one folder, for example `bun test services/orchestra-control`. `test/boot.test.ts` starts the service as the image does (production settings, Entra sign-in, a SQLite file) and checks the health, the version, the web app, the wake ping and the export step. `services/orchestra-control/test/handoff.test.ts` runs the deploy store (the handoff with a substitute lease and blob store, through `openReplicatedDb`), with the write gate. `services/orchestra-control/test/handoff-fence.test.ts` tests the write gate and a last sync that fails in the library (a port of the Sand test). `services/orchestra-control/test/handoff-record.test.ts` tests the handover record, the backoff and the escape `ORCHESTRA_DB_ACCEPT_BEHIND`; `services/orchestra-control/test/handoff-litestream-sync.test.ts` tests the last sync with a fake `litestream` program (Linux and macOS). `services/orchestra-control/test/handoff-litestream.test.ts` runs `openReplicatedDb` with the real `BlobLock`, `LitestreamReplica` and Litestream 0.5.18 against Azurite: `bun run scripts/handoff-litestream.ts` runs it in local Docker containers (no Azure; CI does not run it). The store tests run on SQLite. `services/orchestra-control/test/sqlite-existing.test.ts` opens a store that the code before the PostgreSQL removal made (`test/fixtures/store-before-postgres-removal.sql`) and checks that its tables, indexes and rows do not change.

## The boundary with Sand

- Orchestra is a separate repository and service with its own database (platform ADR 0008). It calls Sand only through Sand's public HTTP API; it never reads Sand's database and has no Sand code at run time.
- The packages copied from Sand (`packages/entra`, `packages/handoff`, `packages/client-core`, `packages/ui-session`) are Orchestra's own copies.
- Orchestra code (`services/orchestra-control`, `apps/orchestra-web`, `packages/orchestra-contract`) imports only the packages (`packages/*`) and its own folder, never another app or service.

## Deploy

`scripts/deploy-orchestra.ts` follows the Sand way: one script, a profile outside the repository, plain Azure CLI steps (and a small ARM template, so that no key goes on a command line), no jumpbox and no Bicep. It reuses the `Orchestra` app registration (it never makes one), makes a Container Apps environment, the store and the container app, deploys the image `ghcr.io/nquandt/orchestra-control:<tag>` (GHCR, public: the app pulls it with no credential), and adds the SPA redirect address. The release workflow builds the image on a GitHub-hosted runner (Docker buildx) and pushes it before the deploy, so the deploy builds nothing. When a person deploys a tag that is not in GHCR, `--build local` (the default) builds it on that machine with `docker buildx build --push` (the Dockerfile, platform and tag of the release workflow) after `docker login ghcr.io`; without Docker buildx the deploy stops and names the release workflow. `--build none` (the release workflow) never builds. The script never runs `az acr build` (an ACR Task, billed); see README, "Release and deploy". `--dry-run` prints the plan (with the container app spec) and calls nothing. The release workflow (`.github/workflows/release.yml`) runs it for a tag `v<version>` (README, "Release and deploy").

The store is the same as sand's control plane (`scripts/deploy-control.ts`), or sqliteless (below). SQLite is the only database engine:

- `--store sqlite` (the default and the only value) with `--min-replicas 0`: a SQLite file on the container's own disk (EmptyDir), that Litestream keeps in Blob Storage (container `sqlite`; the container `archive` holds the rows of dropped tables), and a service that sleeps when there are no requests. During a deploy, the old and the new revision run together; a blob lease selects the one writer (`@orchestra/handoff`): the old revision closes its write gate, syncs, records the handover, and releases the lease, then the new revision restores the file, checks it against the handover record, and writes. A write that comes to the new revision before that waits a short time, else gets 503 with `Retry-After`. `GET /ready` (the readiness probe) is the state of the handoff. The storage account has no shared keys and no public blobs; only the service identity ("Storage Blob Data Contributor") reads it. No secret exists. A crash of the writer loses the writes after the last sync (`syncInterval`, default 1s).
- **The write gate.** The writer closes a write gate before its last sync: at SIGTERM, and when a different copy asks for the writer role. It waits until no write transaction is open on its database, then sets `PRAGMA query_only = ON`. After that, each write fails at once, and reads continue. Thus no write can commit after the last sync. A transaction of the store (`SqliteDb.tx`) holds the database across `await`, thus without the gate its commit could come after the last sync and be lost. The gate (`closeSqliteGate` of `@orchestra/handoff`) needs the bun:sqlite `Database`; `openReplicatedDb` (`main.ts`) gives the handoff the `Database` of `openSqliteFile`. A write that starts after the gate gets 503 with `Retry-After`, as on a copy that is not the writer: `SqliteDb` changes the SQLite error `SQLITE_READONLY` to `UnavailableError`.
- **The last sync.** The last sync is `litestream sync -wait` through the control socket of `litestream replicate` (the file `litestream.sock` next to the database; the generated `litestream.yml` enables it). The command opens the database in Litestream if necessary, writes the new changes to Blob Storage, and gives the local position (`txid`) and the position in Blob Storage (`replica_txid`). The last sync is good only if the command exits 0 and `replica_txid` is not lower than `txid`. After it, the service stops `litestream replicate` with SIGTERM. While Litestream starts and its socket does not answer yet, the service tries the command again, for a maximum of 20 seconds. The service does not use the sync of Litestream at SIGTERM as the last sync: Litestream 0.5.18 opens the database at its first check, 1 second after its start, and a SIGTERM before that check stops it with no sync and the exit code 0. Litestream also exits 0 when Blob Storage is unreachable. Thus the exit code alone does not show that the copy is complete. Before this fix, a writer that gave the role away in its first second lost its writes (Sand found this with a test with real Litestream).
- **Litestream ended by the stop of the container.** In Container Apps the SIGTERM of a stop also reaches the Litestream child, not only the main process: Litestream logs `signal received, litestream shutting down` before the first log line of the stop of the service. (`docker stop` signals only PID 1.) Litestream then ends with the exit code 0 before the write gate and the last sync. Up to 5.6.0 one of two things then happened: the last sync failed (`"litestream replicate" ended before the last sync`), the old copy kept the lease and recorded no handover, and the next copy waited for the end of the lease; or the writer logged `the replication stopped; this instance stops its writes` and released the lease with no last sync. Now `@orchestra/handoff` starts `litestream replicate` again (at most 3 times) after an end that this process did not ask for (the exit code 0, or an end by SIGTERM or SIGINT), and logs it. The last sync then runs against the new process, and the stop completes: mark, last sync, record, release. An exit code that is not 0, or SIGKILL, is a failure as before. The same change is in Sand.
- **A last sync that fails.** If the last sync fails (the sync command fails, Blob Storage is behind the local position, or Litestream stops with an error), the writer does not release the lease, and it logs `the last sync failed ... does not release the lease`. The lease ends after its time (30 seconds) with no renewals, as after a crash. Then the next copy restores the last good sync. The writes after that sync are lost, as in a crash. The writer records no handover, thus the next writer cannot see this loss. `Handoff.release()` does not throw for a failed last sync, thus the stop of the service continues: it completes the requests in progress, closes the database, and exits.
- **The handover record.** The service does not read the position (TXID) of Litestream: Litestream runs as a child process, and its log lines and internal files are not a stable interface. Thus the position is a value that the service writes in the database itself:
  1. When the writer closes its write gate, its last write (in the same turn of the event loop as the gate) is its epoch number in the table `handoff_position` (one row).
  2. Only after a good last sync, the writer records the same number in the metadata `handover` of the lock blob, then releases the lease. The record write uses the lease ID: only the holder can write it.
  3. The next writer reads the record, restores, and reads the mark in the restored file before it opens the file for writes (before the schema of `main.ts` runs). Litestream restores the transactions in order, thus a file with the mark has each write before the gate. If the mark is equal to or higher than the record, the copy becomes the writer.
  4. If the mark is lower than the record, or Blob Storage has no copy while a record exists, the copy does not become the writer. It logs `BehindHandover: the restored copy is behind the handover record ...` with the number, releases the lease, and stays a reader (writes get 503). It tries the restore again after 2, 4, 8 ... up to 60 seconds.

  No record (the first start, or a store of 5.5.0 and earlier): no check. The first good handover adds the table and the record. The table is additive: the schema of `main.ts` does not make it, and the existing tables, indexes and rows do not change (`services/orchestra-control/test/sqlite-existing.test.ts`). A crash or a failed last sync records nothing: then the check is against the record of the handover before. The check finds a restore that is older than the last good handover (for example a wrong or empty blob folder, missing files, or a copy from before the handover). It does not find the writes that a crash or a failed last sync loses after the last good handover. A version before this one that gets the lease removes the record (it writes the metadata of the lock blob as one); then there is no check until the next good handover of this version.
- **The escape.** A refused restore is an outage. If the operator accepts the older copy (the data after the last good handover is then lost), set `ORCHESTRA_DB_ACCEPT_BEHIND` to the number in the log line `BehindHandover` (for example `ORCHESTRA_DB_ACCEPT_BEHIND=12`), and start a new revision. A copy accepts only a record with that number: it logs `The operator accepts the older copy`, removes the record, and becomes the writer. Its next good handover records again. Remove the variable after this start. A value that is not a positive integer stops the start (exit code 2). The library is a copy of Sand's, thus its log line also names the option `acceptBehind`; `openReplicatedDb` (`main.ts`) changes the name of Sand's variable in that line to `ORCHESTRA_DB_ACCEPT_BEHIND`.
- **sqliteless** (the profile field `store: { "url": "https://<host>/<db>/" }`; docs/guide.md, "The two stores"). The database is on a sqliteless service ([nquandt/sqliteless](https://github.com/nquandt/sqliteless)) that Orchestra reaches over Hrana; the lease, the restore and Litestream run there, not in Orchestra. `store.url` must be HTTPS (no credentials, query or fragment) and its path must name the database and end with `/`. The token of the database is never in the profile: the deploy reads it from the environment variable `ORCHESTRA_DB_TOKEN` and stops (exit code 2, before any Azure call) when `store.url` is set and the variable is missing or empty. The container app gets the secret `orchestra-db-token` (the token) and the variables `ORCHESTRA_DB_URL` and `ORCHESTRA_DB_TOKEN` (`secretRef`). It gets nothing of the file store: no `ORCHESTRA_DB`, no `ORCHESTRA_REPLICA_*`, no `LITESTREAM_REPLICA_URL`, no `ORCHESTRA_ARCHIVE_CONTAINER`, no disk (`volumeMounts` and `volumes` are empty lists, so an update takes the EmptyDir disk off an app that had it; `az containerapp update --yaml` sends the containers and volumes of the spec as they are, and the service refuses to start with both `ORCHESTRA_DB_URL` and `ORCHESTRA_DB`). The store step is skipped: the storage account, its containers `sqlite` and `archive` and the role of the identity stay as they are (not deleted, not used), so a rollback is a deploy with the profile without `store`. `syncInterval` has no effect with sqliteless. With no archive, the export-then-drop step keeps a table that has rows (log line `kept ... no archive for its export`). The scale and the revision mode are the same as for the file store (one replica at most, `Single`): see the note on replicas below the profile.
- The PostgreSQL store is removed (CHANGELOG.md, "Remove: the PostgreSQL store"). `--store postgres`, the profile field `store: "postgres"`, `--db-sku` and the profile field `dbSku` stop the deploy with "PostgreSQL is no longer supported; Orchestra uses SQLite with Litestream.". The service does not start when `ORCHESTRA_DB_HOST`, `ORCHESTRA_DB_PORT`, `ORCHESTRA_DB_USER`, `ORCHESTRA_DB_PASSWORD` or `ORCHESTRA_DB_NAME` is set, so that a PostgreSQL deployment does not start on an empty SQLite file. There is no migration tool.

Secrets: none on a command line, in the output or in the profile. The secrets of the app (the sqliteless token `ORCHESTRA_DB_TOKEN`, the platform status key `PLATFORM_STATUS_KEY`) come from the environment of the deploy and go to Azure in the spec file, a temporary file that the deploy removes; `--dry-run` prints `<secret>` for their values. The shared key of the Log Analytics workspace stays in the ARM template of the environment (`listKeys`).

TODO (private networking): the storage account takes requests from the internet with an Entra token only. A later slice puts the environment in a virtual network with a private endpoint for the storage account.

A profile (all fields; `subscription`, `resourceGroup`, `entraApiClientId` and `allowedUsers` are required; there is no Azure registry):

```json
{
  "subscription": "<subscription id>",
  "resourceGroup": "rg-orchestra",
  "entraApiClientId": "<client ID of the Orchestra app registration>",
  "allowedUsers": ["<Entra object ID>"],
  "location": "eastus2",
  "prefix": "orchestra",
  "appName": "orchestra-control",
  "entraScope": "user_impersonation",
  "webClientId": "<optional; default: entraApiClientId>",
  "sand": {
    "url": "https://sand.example.test",
    "scope": "api://<Sand API client ID>/.default",
    "userScope": "api://<Sand API client ID>/sand.use",
    "webUrl": "https://sand.example.test",
    "relayAudience": "<optional> api://<client ID of the registration with the app role Orchestra.SandRelay>",
    "relayCaller": "<optional> <client ID of Sand's managed identity>"
  },
  "agentPlane": { "url": "<optional> https://<Agent Plane host>", "scope": "api://<Agent Plane client ID>/.default" },
  "store": { "url": "<optional; sqliteless> https://<host>/orchestra/" },
  "syncInterval": "1s",
  "minReplicas": 0,
  "imageTag": "<default: the git short SHA>"
}
```

One replica at most (max replicas 1; `minReplicas` is 0 or 1): the store serializes its writes in one process (the mutex in `db.ts`), which fits the one SQLite writer.

With sqliteless the deploy keeps these limits as they are: `maxReplicas: 1` (fixed in `appSpec`), `minReplicas` 0 or 1 (checked in `parseDeployment`, the comment there names the blob lease and the mutex of `db.ts`), and `activeRevisionsMode: Single` (during a deploy the old and the new revision still run together for a short time; with sqliteless both write to the same database, and no lease is needed). Orchestra holds no lease then, but the limits are not only for the lease: `LibsqlDb` keeps the mutex for the writes of one process, and the sweeps (dispatch, the export-then-drop step, the wake pings) run in each replica. More than one replica is a separate change.

## Project leads

A lead belongs to one project member (`owner_kind = 'person'`) and uses that person's own inference; shared project leads remain reserved. New threads are private. Their owner can share a thread with the project (Shift+S) or make it private again; workspace chats cannot be shared. Project members can read shared threads, child cards, and sanitized transcripts through Orchestra, read only. A private thread is not found for other members. Only the owner may contribute, rename, steer, stop, approve/reject, archive, or change visibility; only they can change their lead settings. A non-owner gets 403 for writes to a shared thread; a person outside the project gets 404.

`GET /v1/projects/{id}/lead/threads?owner=all|me` defaults to the caller's threads and project-shared threads; `owner=me` returns only the caller's threads. Each item adds `ownerUserId`, `ownerName`, and `visibility`. `GET /v1/lead/threads/{tid}` and `GET /v1/lead/delegations/{did}` provide shared thread and child-card views. `GET /v1/lead/threads/{tid}/transcript?after=N` and `GET /v1/lead/delegations/{did}/transcript?after=N` return paged sanitized items. Private thread and child routes return 404 to other members; viewers can read shared chats but cannot write.

Upgrade note: startup adds `lead_threads.visibility` with the default `private`. Existing threads stay private. No manual data migration is needed. The same migration runs on the file store and sqliteless.

Upgrade note (thread kinds): SQLite cannot drop a NOT NULL constraint, so startup makes `lead_threads` again once, in the migration transaction, when it has no column `kind` (`src/schema.ts`, `LEAD_THREAD_KINDS`; the writer of the handoff runs the same steps). The rows are copied with their rowid; every existing thread becomes a `work` thread with its work item, and `work_item_id` becomes nullable (a check keeps it set for `work`). No row and no work item is deleted: the work items that earlier threads made stay, and a person can close them. An older image keeps working on the new table (its inserts get the default `work`).

The sidebar lists the caller's chats and a **Shared in <project>** section for each project with shared chats. The owner opens their own lead and child sessions in the live Sand chat with their delegated token. Members open shared chats in a polling read-only Orchestra transcript and see the line **Read-only: this lead uses <owner>'s inference.** They see no composer or thread controls.


`GET /v1/projects/{id}/lead` reads or initializes the caller's lead (auto start on, limits 3 live children per thread, 5 live children per person/project, and 20 delegations per UTC day). `PUT /v1/projects/{id}/lead/settings` changes `autoStart` and `model` with `expectedVersion`. A thread is one lead Sand session. It has a **kind** (`kind` in the API and in `lead_threads`):

| Kind | Work item | Made by |
| --- | --- | --- |
| `quick` | none (`workItemId: null`) | `POST /v1/projects/{id}/lead/threads` without `workItemId`: the start page, New thread and the project composer |
| `work` | exactly one (`workItemId`); the lead session is the session of that item | the same call with `workItemId`: **Start a thread about this** on a work item |

`run` (a thread that an automation makes) is reserved in the database check, not built yet. `POST /v1/projects/{id}/lead/threads` accepts `{clientThreadId, title?, workItemId?, prompt}`. A quick thread makes no work item; its lead has no linked item, no `orchestra.work` label and no claim, and its first prompt says that the thread has no work item. The lead of a quick thread can still make work items with `work_create` (proposed) when the person asks; `lead_delegate` makes the child's own item as for any thread. For a work thread the item must be proposed or ready: a proposed item is promoted to ready (cause `lead_promoted`), then the created lead session claims it without overwriting a concurrent human change; its session has the label `orchestra.work`, its capability links the item, and its first prompt names the item. A retry with the same `clientThreadId` and the same content returns the thread (also when its item is claimed by then); other content is `409 conflict`. The web app shows the kind as a small **Quick** or **Work** label in each thread row and in the thread header, where a work thread links its work item.

Lead and child sessions are created by orchestra-control with its existing app-only Sand identity and `x-sand-on-behalf-of` set to the thread owner. Sand's delegated token remains person-scoped: it cannot read another person's sessions. Orchestra's service reads only sessions it created, on behalf of the recorded owner, and returns a sanitized transcript only when the thread is shared with the project. The transcript includes redacted user/assistant text and tool names with short summaries; known secret-like values and environment assignments are redacted, while tool outputs and command arguments are omitted. The owner's Sand service grant must remain active. No token, provider login, or service credential enters a session or prompt.

The role prompt asks the lead to plan, write concise briefs, delegate, inspect results, and report; it explicitly forbids code pushes. When the Sand relay is configured, the lead has the tools `lead_delegate`, `lead_steer`, `lead_delegation_get` and `thread_rename` (see Agent tools); `LeadStore.delegate`, `steer`, and `renameThread` keep the validation and deterministic ids. A delegation from the tool follows the lead settings: it starts when auto start is on and there is capacity, else it stays `proposed`. The role prompt names these tools only when the relay is configured; without the relay it tells the lead to give the person the briefs. Agents cannot set work to `done` or `cancelled`; a person owns those transitions. When Sand refuses the create call of a lead or a child with a 4xx other than 408 and 429 (for example no grant, `not_allowed` or `policy_required`), Orchestra does not try again: a new thread is archived and the request answers `409 invalid_state` with `sand_<code>`, and a delegation becomes `failed` with `resultState` `sand_<code>`. Other errors are tried again after 5 seconds. When Sand ends a child session at its limit (`deadline` or `turn_limit`), the delegation becomes `failed` with `resultState` `deadline` or `turn_limit` and a `resultSummary` that tells the lead the task is not complete; the lead reads it with `lead_delegation_get`.

When auto start is off, or live capacity is full, a new delegation stays `proposed`; only the thread owner can approve or reject it. A new child work item is promoted to ready and claimed by its own Sand session. No work-item state moves automatically when a child turn ends. `POST /v1/lead/delegations/{id}/stop` interrupts a child; `POST /v1/lead/threads/{id}/archive` interrupts the lead and its live children. `GET /v1/lead/delegations/{id}` includes the brief; thread/list views omit briefs.

The existing global Sand event-feed consumer routes `orchestra.thread` and `orchestra.delegation` labels. Event receipts make replay idempotent; delegation result state and the shared cursor commit in one transaction. If the event cursor expires, Orchestra polls child prompts before advancing it. For `report=reply`, completed first-prompt replies are limited to 2,000 characters, held for 30 seconds for batching, then sent to the lead with an explicit untrusted-data marker and a stable Sand prompt request id. `report=none` does not roll up. `report=notify` stores the result for the person's delegation view but does not send a separate push notification.

No new environment variables, Azure resources, or runtime dependencies are introduced. Leads use the existing `ORCHESTRA_SAND_URL`, service scope/identity, Sand `Sand.Service` role, and per-person Orchestra grant described under [Dispatch](#dispatch-slice-7). Startup applies additive `leads`, `lead_threads`, `lead_delegations`, and receipt tables. The shared `leadRolePrompt` v5 includes bound repository context, names the agent tools when the relay is configured (with `memory_list` for the project memory, and a short note on Overview canvases and `canvas_propose`; the full canvas reference comes only in the first prompt of a canvas thread), instructs the lead not to push, and requires stand-alone child briefs.

