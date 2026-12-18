# Changelog

Orchestra releases on a tag `v<version>`, the version in the root `package.json` (platform ADR 0008).

## Unreleased

## 5.21.1

- Web: a canvas no longer shows "This canvas stopped" after the computer slept or the tab was hidden for a time. The watchdog counted 10 seconds from the last answer, so the first check after a pause of the page's own timers stopped the frame before it had a ping to answer. Now it counts from the first unanswered ping, and a pause of the page starts it again. A frame that loops still stops.
## 5.21.0

- API (additive): the team agent of a project (docs/design/project-agents.md, step 3). `GET /v1/projects/{id}/agent` shows the agents from Agent Plane whose registry entry names the project key, and the chosen one. `PUT` (owner) chooses an agent from that list, and `DELETE` (owner) removes it. A workspace has no agent.
- Sessions: with a chosen agent, a new lead thread gets the agent's lead persona instructions, and a delegated child or a dispatch session gets the worker persona. Each also gets the agent's MCP servers. Orchestra sends them to Sand as `instructions` and `mcp` of the new sandbox. If Agent Plane fails, or the registry no longer names the project, the session starts as before.
- Web: project settings have an Agent section: the chosen agent, its personas and MCP servers, and (for owners) a list to choose or remove it.
- Config: `ORCHESTRA_AGENTPLANE_URL` and `ORCHESTRA_AGENTPLANE_SCOPE` (both or neither); the deploy sets them from the optional profile field `agentPlane` `{ url, scope }`. Orchestra calls Agent Plane 0.17.0 or later with its own identity, which needs the app role `AgentPlane.Invoke`.
- Migration: the table `project_agents`.

## 5.20.1

- The release files of 5.20.0. The tag `v5.20.0` was pushed on the commit before them: it has the same code, but its `package.json` says 5.19.1. Use 5.20.1.

## 5.20.0

- API (additive): project keys and unique shared names (docs/design/project-agents.md §4). A shared project has an immutable `key` (`^[a-z][a-z0-9-]{1,39}$`), unique in the deployment; `Project.key` is null for a workspace. `POST /v1/projects` takes an optional `key`; without one the server derives it from the name. A taken key is 409 `key_taken`; a name that another shared project has (case-insensitive) is 409 `name_taken`, at create and at rename. Workspaces have no key and their names are not checked. The same `clientProjectId` again still returns the same project.
- Migration: the column `projects.key` and a unique index on (tenant, key). Each start gives a key to each shared project that has none, from its name; a duplicate gets `-2`, `-3` in created order. Existing duplicate names stay.
- Web: the New project form shows the key, proposed from the name as you type and editable before Create, and shows `name_taken` and `key_taken` inline. Project settings show the key.

## 5.19.1

- Web: the add-repository form in project settings puts the repository search on its own full-width row, with the base branch and the buttons below it. Before, the open list pushed the base branch field down, and it cut the repository name and the placeholder. Each list row shows the full name first, and Private or Public and the push date on a second line. No API change.

## 5.19.0

- Web: the sidebar "Projects" heading links to all projects, and a "+" button next to it opens "New project". Before, only the command menu (Ctrl+K) offered "New project".

## 5.18.2

- Web: Reload on the new-version bar keeps the page that is open (the `#/…` route); before, it opened the app root. No API change.

## 5.18.1

- Web: the Start greeting no longer takes a one-word email handle (for example `mirachen@…`) as a first name; it names the person only when the login has a separator (`Mira Chen`, `mira.chen@…`). No API change.
- Web: project settings use the list width, so the v4.4 section nav, label column and controls fit their 1000 px box; before, the 760 px reading width squeezed the option cards and cut repository names to one letter. No API change.

## 5.18.0

The v4.4 gaps: labels and assignees, person comments, thread kinds and thinking, project lead defaults, and the inset shell. All API changes are additive.

- API (additive): `LeadThreadCreateBody.kind` and `thinking`; `LeadSettingsBody.defaultKind`, `defaultThinking`, `instructions` and `expectedLeadVersion`; project defaults use optimistic `expectedVersion`. Work threads without `workItemId` create an item from the prompt's first line. Sand thinking is configured only when `config.thinking` is reported. Web: Start exposes Quick/Work and reported thinking levels; project lead settings save from a draft with Discard and an in-app leave dialog.

- Web: the v4.4 inset panel, Start greeting and status lists, and quiet Overview/Work loading skeletons match the locked shell; dependency counts use singular grammar for one.
- API (additive): `POST /v1/projects/{id}/work/{itemId}/comments` accepts `clientCommentId` and `text`; comment responses add optional `authorKind` and `canComment`, and other members receive `work_comment` Inbox updates.
- API changes are additive: project label routes `GET/POST /v1/projects/{id}/labels` and `PATCH/DELETE /v1/projects/{id}/labels/{labelId}`, plus optional work-item fields `labels`, `sponsorUserId` and `agentAssignee`.

## 5.17.0

The v4.4 screen design (docs/design/screens/2026-12-16-v4.4/) on all pages. No API change.

- Web: the v4.4 command menu groups commands and navigation results with 16 px icons and shared per-key shortcut caps; shortcut sequences show a cap for each key, with “then” between steps.
- Web UI: v4.4 shared tokens now match the locked dark/light palette; shared Status, segmented/filter controls, key caps, tags, avatars and metadata components provide the common screen primitives. Inputs and composers use the field fill and control border, and buttons use 28 px controls.
- Web: the v4.4 shell uses the 240 px v2 sidebar, a field-filled New thread action with a shared [N] key cap, amber Inbox count, project tiles and settings access at the foot. Project headers show compact metadata, My threads reports its thread and project counts with middle-dot separators, and project tabs use the fixed 48 px header / 36 px tab chrome; Automations stays visible as a disabled proposal tab.
- Web: Inbox, My threads, project Threads and Start use v4.4 Status rows and segmented/filter controls; thread filters missing from the API run on the client.
- Web: thread headers use shared Status and SegmentedGroup controls, tool rows show result Status, the lead's question is a flat warning block, and thread/start composers use field fill and borderless selectors.
- Web: Work uses the v4.4 board controls and status glyphs, condensed item properties and Status history, and the borderless New work item dialog with shared key caps.
- Web UI: Overview sections now use hairline headings, links and status glyph rows; project settings and personal preferences use v4.4 option cards, segmented groups, switches and scoped preference controls.
- Web: the setup row shows a failed step. A setup notice of level warn or error (for example a clone that could not resolve its host) before the agent's first output now joins the setup row instead of a separate red line. The row then shows a warning glyph and tone in place of the green check, names the count ("Setup · 8 steps · 1 failed", or "1 warning"), and keeps the failed step's message on one line under the summary in the danger tone, at every detail level (Compact too); opened, it lists each step with its own state (`setupSummary` in `packages/ui-session/src/lib/detail.ts`). The client accepts a `warn` notice level (additive). No API change.

## 5.16.1

- Web: a short thread sits at the bottom; Latest shows only when scrolled up. In a thread (the full page, the second pane and a session page) a transcript shorter than the view sits just above the composer, as in a chat, and new messages push it up; a longer one scrolls as before. The "Latest" button shows only when the transcript really scrolls and the view is more than 40 px up from the bottom, checked again on scroll, on resize and when the content changes (`showLatest` in `packages/ui-session/src/lib/follow.ts`). No API change.
- Agent tools: a lead can list the board of its project with the new read tool `work_list` (lead sessions only). Arguments, all optional: `state` (one state or a list, e.g. `ready`), `query` (text in the title), `limit` (default 50, at most 200) and `cursor` (`next` of the page before). It lists the items of the session's own project (from the capability, never from the arguments) with the same store read and project rights as `GET /v1/projects/{id}/work` (a viewer reads it), newest change first: id, title, state, priority, assignee (the session that holds the claim), `updatedAt` and the pull request count, without the brief (`work_get` has it). The lead role prompt is v6 (names `work_list`). Additive.
- Web: tabs and scroll bars no longer move the page. A project's header and tab row keep one width and place on all its tabs (the widest tab width; the content of each tab keeps its own width under the same centre), and a selected tab keeps its width when its label turns bold (also the canvas tabs, the settings layers and the thread detail switch). Every scroll box of page content reserves room for its scroll bar (`scrollbar-gutter`), so a page no longer shifts sideways when it gets long enough to scroll (docs/architecture.md, Layout). No API change.

## 5.16.0

- Web: the Inbox is a tool page of two full-height panes, as a mail client: the list (400 px) sits next to the sidebar with its own scroll, and the preview fills the rest, its content left-aligned in a reading column (docs/architecture.md, Layout). Updates and All show one entry per subject (a work item, or the lead thread of a child): the newest event with a count of the earlier ones, and in the preview the subject's history, newest first, with its pull requests once. Done and Snooze apply to the whole subject; a newer event brings it back. Needs you cards stay one per card; in All a card shows together with its subject's updates. The selected row has a background and a left accent (keyboard focus keeps the shared focus ring), and the preview header names the kind and title of the subject, with the project as meta. Keys and actions are unchanged. No API change.
- Web: a work item brief shows its Markdown (headings, lists, code, links) in the flyout and on the work item page, with raw HTML shown as text; Markdown headings and lists are styled in the transcript too. At 1280 px the board no longer slides under the work item flyout: it scrolls sideways inside its own area and the page stays put. From 1920 px a thread opened from My threads or a project's Threads opens as the second pane next to the list (Open full page, Close or Esc), and the address names the thread so the link can be shared; below 1920 px a click opens the thread page as before (docs/architecture.md, Layout). No API change.
- Web: the lead's role prompt never shows in a thread, also not as a Queued row while the session starts, as the first transcript row, as a failed prompt, in the chat preview or in titles. Every place maps the first prompt through one rule (`leadPromptText` in the contract): the person's request after "Initial request:", or nothing. The thread now has `firstPromptId` and `initialPrompt` (additive, optional), so the web app matches the role prompt by prompt id; the thread transcript endpoint returns the request in place of the role prompt. Project sessions and the work item's live transcript use the text rule.
- Overview canvases: edit a canvas with the project lead. The code view of a personal canvas has an aside "Ask the lead": a request starts a quick thread with your lead (or continues the open one for that canvas) with the canvas reference (format, markup rules, helpers, script API, queries with parameters and fields, components) and your draft as context. The lead answers with the new agent tool `canvas_propose`, which keeps a proposal for you and that canvas (checked as a save: 64 KiB, schema, markup, script, secrets), never a version; the lead cannot save, publish or change a canvas. Open a proposal to see the diff of name, needs, markup and script against your draft and, after "Run the preview", the preview in the same sandbox; Accept makes it your draft (Save makes the version), Reject closes it. API (additive): `POST /v1/projects/{id}/canvases/{cid}/lead`, `GET .../canvases/{cid}/proposals` and `POST .../proposals/{pid}/decision`; only the owner of the canvas reads its proposals. Store: new tables `canvas_proposals` and `lead_thread_contexts` (SQLite and sqliteless). The lead role prompt is v5 (a short canvas note). With an older service the aside says that it does not support this yet.
- Web: one quiet focus mark per control. A text field or composer (the start page, a thread, the project composer, dialogs, settings) no longer shows a second outline on the field inside its box: the box's border brightens instead (a 3.2:1 change in light, 3.4:1 in dark). Buttons, links, tabs, rows and chips show a ring on keyboard focus only, from one shared rule in `tokens.css`. New preference `focusRings` (`subtle`, the default, or `strong`) under My preferences, Accessibility: Strong gives every focused control, text field boxes included, a clear 2 px ring with an offset. It applies from the person's default, not per project. API: `focusRings` is a new key of `/v1/me/preferences` (additive).

## 5.15.1

- Agent tools: the Sand relay sign-in (`POST /sand-relay/mcp`) accepted only tokens with `idtyp: app`. Entra sends `idtyp` only as an optional claim of the resource app, so the real token of Sand's managed identity had none, every relayed call got 401 ("the relay token is not an app token"), and the harness of a lead or child session dropped the `orchestra` MCP server (no `work_*`, `lead_*` or `memory_*` tools). A token with no `idtyp` is now an app token when it has no `scp` and its `oid` is its `sub`, the rule that Switchboard's relay uses; a token with `idtyp` is still judged by it alone. No configuration change.

## 5.15.0

- Web: calmer layout for wide screens. Pages sit in a centred column of one of three widths: reading (760 px) for threads, the start page, settings and a work item; list (1120 px) for My threads, project Threads, the Work list, Inbox and Projects; wide (1600 px) for the board and the Overview. The work item flyout, the thread context column and a thread's child peek take their own column from 1440 px, and the page centres again next to them; below 1440 px the flyout and the peek cover the right side as before. From 1920 px the flyout is a second pane with a divider to drag, and its width is kept per person. The Work list and the thread lists draw plain rows with a hairline between them instead of a card per row. Page headers line up with the column under them, with one spacing and type scale (docs/architecture.md, Layout). No API change.

## 5.14.1

- Web: the Overview's In flight panel no longer stays on "Loading…", and the Repos panel counts the open pull requests. Both read `GET /v1/projects/{id}/dispatches`, which gives summaries with no runs and no pull requests; the views threw on them. They now read the new `?detail=1&limit=N` (additive: the open dispatches, then the newest settled ones, with runs, open requests and pull requests); with an older server the panels show their empty text. A canvas view that throws now gives the panel an error and reports it, instead of no result.

## 5.14.0

- Threads have a kind: `quick` (a short thread with the project lead, no work item) or `work` (bound to one work item; the lead session is the session of that item). A thread from the start page, New thread or the project composer is quick and no longer makes a work item; its lead can still make work items with its tools when you ask. **Start a thread about this** on a proposed or ready work item makes a work thread (a proposed item becomes ready, and the lead claims it). API: `LeadThread.kind`, and `workItemId` is null for a quick thread; `POST /v1/projects/{id}/lead/threads` with `workItemId` makes a work thread and now also takes a proposed item; the `lead_question` card has `itemId: null` for the lead of a quick thread. Web: a small Quick or Work label in the thread lists and the thread header, which links the work item of a work thread. Upgrade: startup makes `lead_threads` again once (a nullable `work_item_id` and `kind`); existing threads become work threads with their item. The work items that earlier threads made stay: nothing deletes them, and a person can close them (Cancel work item).
- Web: the start page (`#/`, also what New thread (N) opens): one composer to start a thread with a project lead. Chips pick the project (the route's project, else the project of your newest thread, else the Workspace) and the model of your lead in that project; a line under the box shows the base branch and the repo count. Enter sends, Shift+Enter adds a line. A "/" at the start lists /new, /project, /model and /rename. Under the composer: Waiting for you (lead questions from Needs you) and Recent threads; a person with no threads gets three starter cards. The separate New thread page is gone: `#/new-thread/{project}` opens the start page with that project selected.
- Web: threads. The UI says "thread" for a lead conversation (API fields and routes of the server are unchanged). A fixed sidebar has New thread (N), Inbox with a count of what needs you, My threads, and the projects, each with Overview, Threads, Work and Settings. New routes: `#/inbox`, `#/threads`, `#/projects/{id}/overview|threads|work|settings` and `#/projects/{id}/threads/{thread}`; old chat links open the new pages. Ctrl+K has "Create, from any page" (New work item C, New thread N) and Go to Inbox (G I), My threads (G T) and Work (G W).
- Web: the Inbox has two panes. The list has the tabs Needs you, Updates and All; the preview shows the context (thread, work item, pull requests) and the actions of the card (answer a question or an approval with the request card or in your own words, submit or resume a held run, done or return a review, promote). Keys: j/k move, Enter opens, E marks done, H snoozes until tomorrow 08:00 (more snooze times in the menu). The sidebar count leaves out snoozed cards.
- Web: the work item flyout and the New work item dialog. A click on a work item in the list or the board opens a 440 px flyout with its own link (`#/projects/{id}/work?item={item}`); Esc closes it and j/k move to the next item. The flyout has the key, Open full page, the title, Start a thread about this and Start agent run (where dispatch is on), a properties grid (status, priority, assignee, repos), the brief with its acceptance items and the activity. New work item (C, Ctrl+K, a column's +) opens a dialog: project, title, brief, status (Workflow only) and priority, Create more, Create and, where dispatch is on, Create and start agent run. Ctrl+K on a work item page or with the flyout open lists "This work item" first (start a thread, start agent run, change status, copy link). No API change: the web client now also sends the priority, which the server already took.
- Web: the thread view. A detail switch in the thread header (Compact, Detailed, Verbose) saves the project's thread detail preference. Compact shows the messages and one line per group of agent steps ("4 steps · 1 task · show"); Detailed shows each tool row and a task card for each delegation (its agent run state and pull requests; a click opens the peek); Verbose also opens the tool output. The setup lines before the agent starts (making and starting the sandbox) fold into one line. The lead's role prompt never shows: the first message shows only your goal (it showed the hidden instructions as your message before). An open question of the lead shows under "The lead asks you" above the composer. On wide screens a Thread context column shows the project, the work item, the pull requests, the agent runs and the sandbox state. My preferences now apply: Start page (Overview opens the Overview of your last used project at `#/`; New thread still opens the start page), Inbox notify (which cards count in the sidebar badge and show in Needs you; with failed runs, failed runs and children too) and Density (one-line rows in the thread lists).
- API: `GET /v1/updates`, the caller's updates of the last 14 days (work done, runs done or failed, children done or failed), additive.
- Two settings layers. Project settings (owners change them): a tracking mode for each project, Threads only, Simple issues or Workflow (`PUT /v1/projects/{id}/settings/tracking-mode`, `Project.trackingMode`); new projects start as Simple issues, existing projects stay Workflow, and work items keep their states. My preferences (one person, a default and a value per project): work view, group by, density, thread detail level, start page and Inbox notify (`GET`/`PUT /v1/me/preferences`). The Work page follows them: a grouped list or a board, an open and closed list for Simple issues, and no Work page for Threads only. The board options that were kept in the browser move to the preferences.
- Web: Overview canvases. The Overview is now the default page of a project. It shows a canvas: a page built from markup, an optional script and the data it reads, run in a sandboxed frame with no network and no access to the sign-in, reading data only through the page with the rights of the person who looks at it. The built-in Overview has Ask the lead, my threads or everyone's, work in flight, what agents finished and the repositories. Each person keeps up to 3 canvases per project, edits the code with a preview, imports and exports `.canvas.json` files, and sets a default; owners publish templates and pick a project default. A canvas from another person asks before its first run. New API (additive): `/v1/projects/{id}/canvases...`, `/work-history` and `/metrics/completed-by-agent`; new tables `canvases`, `canvas_versions`, `canvas_choices`, `canvas_project_defaults`, `canvas_trust` and `canvas_state`. A canvas document is at most 64 KiB.

## 5.13.0

- Web: a TanStack Query data layer. Pages switch without a reload, chats and boards show cached data at once and catch up in the background, transcripts load only new items, and the cache is kept per person in IndexedDB for up to 24 hours (cleared at sign-out).
- Web: every row of the collapsed sidebar shows one 32 px mark on one center line (New chat, Needs you, chats, projects); state dots sit on the mark.
- Docs: `docs/design/ux-review-1.md`, a UX review of 5.12.0 with a vocabulary for the UI.

## 5.12.0

- Web: a TanStack Query data layer. Pages switch without a reload, chats and boards show cached data at once and catch up in the background, transcripts load only new items, and the cache is kept per person in IndexedDB for up to 24 hours (cleared at sign-out).
- Web: the work item peek is a flyout over the board, cards size to their content with fewer chips, column headers stay visible, item pages use flat sections, recorded items show who recorded them, and the collapsed sidebar rail and chat states are consistent.

## 5.11.0

- Web: the shell adds a per-person sidebar, account menu, command menu, and keyboard shortcuts.
- Web: project boards use five work columns, keep cancelled and older Done items behind per-person display options, create items inline in Proposed or Ready, and open details in a keyboard-driven peek.
- Each person gets a Workspace at first sign-in. It appears first in the project sidebar and is the default for New chat.
- Project chats are private by default. Owners can share them, and members can read shared chats in the sidebar.
- `POST /v1/projects/{id}/work/{itemId}/record` records work done outside Orchestra: the item moves to done with its GitHub pull requests (a submission of kind `external`) and an optional note as a comment.
- Web: the chat view shows each child session as one step with a state word, and a click opens the child in a peek panel. The composer keeps a fixed height, with open requests just above it. Esc twice stops the lead. The header renames the chat on click and has a `...` menu with Archive and Stop. The chat list takes j/k, Enter, Space (last message) and e (archive, with Undo; an archived chat leaves the list), and a chat with an open request stays first. API: `PATCH /v1/lead/threads/{id}` renames a chat.

## 5.10.1

- Web: a chat with the generic title shows the person's initial request as its title, not the start of the lead role prompt.

## 5.10.0

- Web: project headers and tabs stay aligned, and work boards use the available width. Work item pages show submission pull requests, review actions and a collapsed live transcript. Settings label service members and confirm repository removal inline.
- The chat list opens one New chat composer, uses goal titles, and marks lead sessions the person cannot open.
- Needs-you cards can be dismissed and hide items that are done or cancelled.

## 5.9.0

- The web app now centers on Chats and Projects. Work, Chats, and Settings replace the old project tabs; the session and sandbox pages are gone.
- The Chats list now shows one row per lead thread, ordered by attention and recent activity.

## 5.8.0

- A second store: sqliteless over Hrana, selected by `ORCHESTRA_DB_URL` and `ORCHESTRA_DB_TOKEN` (docs/guide.md, "The two stores"); the local file stays the default. A reset connection or a 502/503 of its gateway answers 503 with `Retry-After`.
- The deploy can run Orchestra on sqliteless: the optional profile field `store: { "url": "https://<host>/<db>/" }` (HTTPS, a path that ends with `/`). The token is never in the profile: the deploy reads it from the environment variable `ORCHESTRA_DB_TOKEN` (the release workflow: the secret `ORCHESTRA_DB_TOKEN` of the environment, for the Deploy step only) and stops when it is missing. The app then gets `ORCHESTRA_DB_URL` and the token as a secret, and no part of the file store (no file, no Litestream or replica variables, no archive container, no disk). The storage account stays, not used, for a rollback. A profile without `store` deploys as before (docs/architecture.md, "Deploy").

  Upgrade note, to move a deployment from the file to sqliteless:

  1. Stop Orchestra, so that nothing writes (for example, deactivate its active revision). The writer does its last sync to Blob Storage at the stop.
  2. Get the current database: `litestream restore -o orchestra.db abs://<storage account>@sqlite/orchestra` (a sign-in with read access to the storage account).
  3. Import it into the Orchestra database of sqliteless with `warden import` (the sqliteless README has the arguments).
  4. Set the secret `ORCHESTRA_DB_TOKEN` (the bearer token of that database) in the environment of the deploy, and add `"store": { "url": "https://<host>/orchestra/" }` to the profile (`ORCHESTRA_DEPLOY_PROFILE`).
  5. Deploy (the release workflow, or `ORCHESTRA_DB_TOKEN=... bun scripts/deploy-orchestra.ts --config <profile.json> --image-tag v<version>`). The new revision has no disk and no Litestream; check `GET /healthz`.

  To go back: remove `store` from the profile and deploy. The file store then restores its last copy from Blob Storage: the writes made on sqliteless are not in it.

## 5.7.0

- Worker sessions can open draft pull requests only; a person marks them ready after review.
- A project member can submit a held dispatch for review when its current Sand session has a recorded pull request (`POST .../dispatch/submit`).
- Chore: Dependabot watches the Bun workspaces, the Dockerfile of `images/orchestra` and the GitHub Actions; the major version of TypeScript is held.

## 5.6.1

A Sand of 0.36.1 or later is necessary for the pull request links of a session whose agent calls the pull request tool through the meta-tool `call_tool` of the gateway (the usual case): Sand 0.36.0 does not record such a pull request. `requires.sand` does not change (`>=0.32.0`); with an older Sand the work item shows the branch search link.

- Fix (store handoff, docs/architecture.md, "Litestream ended by the stop of the container"): in Container Apps the SIGTERM of a stop also ends the Litestream child, before the write gate and the last sync. The last sync then failed (the old copy kept the lease, no handover record, the next copy waited about 30 seconds), or the writer released the lease with no last sync. Now `@orchestra/handoff` starts `litestream replicate` again (at most 3 times) after an end that the process did not ask for, so the stop completes with its last sync and its record. A port of the Sand fix; `packages/handoff/src/azure.ts` is equal to the Sand file. Tests: `handoff-litestream-sync.test.ts` (4 new), `handoff-litestream.test.ts` (2 new, with real Litestream in Docker).

## 5.6.0

The PostgreSQL store is removed: SQLite with Litestream is the only store. A deployment with `--store postgres`, the
profile field `store: "postgres"` or `dbSku`, or the variables `ORCHESTRA_DB_HOST`, `ORCHESTRA_DB_PORT`,
`ORCHESTRA_DB_USER`, `ORCHESTRA_DB_PASSWORD` or `ORCHESTRA_DB_NAME` does not deploy or start, and there is no migration
tool for its data. Also: fixes of the store handoff (a write gate, the last sync through the control socket of
Litestream, the handover record, `ORCHESTRA_DB_ACCEPT_BEHIND`, 503 for a write after the gate), the cause
`person_promoted`, and links to the pull requests of a Sand session. Orchestra needs Sand 0.32.0 or later, as 5.5.0.
The pull request record needs Sand 0.36.0; it is optional. API 1. `GET /v1/version` gives `requires.sand.version`
`>=0.32.0`.

Upgrade from 5.5.0:

- A deployment with the PostgreSQL store: do not deploy 5.6.0. Read the entry "Remove: the PostgreSQL store" below
  first. A deployment with the default store (`store` unset or `sqlite`): no step.
- At this deploy, the writer of 5.5.0 gives the writer role to 5.6.0 with the stop of 5.5.0, one last time: no write
  gate, the old last sync and no handover record. A writer of 5.5.0 that started less than 1 second before its stop
  can lose its writes, as before. From the next deploy, the writer of 5.6.0 uses the write gate, the new last sync and
  the handover record.
- The handoff result (the last sync through the control socket and the handover record) was verified with Litestream
  0.5.18 on Azurite only, not on Azure Blob Storage. After the deploy, look in the log for `BehindHandover` and for a
  failed last sync.
- Do not set `ORCHESTRA_DB_ACCEPT_BEHIND` in the deploy profile.

Changes:

- Remove: the PostgreSQL store. SQLite with Litestream replication to Blob Storage is the only store (owner decision:
  the platform uses SQLite only). A deployment with the default store (`store` unset or `sqlite`) is not affected: the
  SQLite file opens with no change to its tables or rows (`services/orchestra-control/test/sqlite-existing.test.ts`).
  The service does not start when `ORCHESTRA_DB_HOST`, `ORCHESTRA_DB_PORT`, `ORCHESTRA_DB_USER`, `ORCHESTRA_DB_PASSWORD`
  or `ORCHESTRA_DB_NAME` is set, with "PostgreSQL is no longer supported; Orchestra uses SQLite with Litestream.", so
  that a PostgreSQL deployment does not start on an empty SQLite file. `scripts/deploy-orchestra.ts` stops at `--store
  postgres`, the profile field `store: "postgres"`, `--db-sku` and the profile field `dbSku`: remove them (or set
  `store` to `sqlite`). There is no migration tool for the data of a PostgreSQL database. The deploy no longer makes the
  Key Vault, the secret `db-password`, the PostgreSQL flexible server, its database or its firewall rule; it does not
  delete them either: remove them by hand when no rollback needs them. The tests that ran only with
  `ORCHESTRA_TEST_POSTGRES` are removed, and the store code has no second SQL dialect (`PostgresDb`, the `?` to `$n`
  change, `Db.dialect`).
- Fix: the last sync of the store handoff (docs/architecture.md, "The last sync"; a port of Sand's fix). With
  Litestream 0.5.18, a writer that gave the role away (a deploy, a request for the role) in its first second after it
  became the writer lost its writes. Litestream opens the database at its first check, 1 second after its start; a
  SIGTERM before that check stops it with no sync and the exit code 0, and the service took this as a good last sync.
  Litestream also exits 0 when Blob Storage is unreachable. Now the last sync is `litestream sync -wait` through the
  control socket of Litestream (`litestream.sock` next to the database, enabled in the generated `litestream.yml`),
  and it is good only if Blob Storage has the local position (`replica_txid` >= `txid`); then the service stops
  Litestream with SIGTERM. Tests: `services/orchestra-control/test/handoff-litestream-sync.test.ts` (a fake
  `litestream`), and `services/orchestra-control/test/handoff-litestream.test.ts`, which runs `openReplicatedDb` with
  the real `BlobLock`, `LitestreamReplica` and Litestream 0.5.18 against Azurite in Docker:
  `bun run scripts/handoff-litestream.ts` (it skips without `ORCHESTRA_TEST_LITESTREAM=1`; CI does not run it).
- Add: the handover record of the store handoff (docs/architecture.md, "The handover record" and "The escape"; a port
  of Sand's change). When the writer closes its write gate, its last write is its epoch number in the new table
  `handoff_position` (one row). After a good last sync it records that number in the metadata `handover` of the lock
  blob (with the lease ID), then releases the lease. A failed last sync or a crash records nothing. The next writer
  restores and, if a record exists, becomes the writer only if the restored file has that mark or a higher one; else
  (an older copy, or no copy in Blob Storage) it logs `BehindHandover ...`, releases the lease, stays a reader (writes
  get 503) and tries the restore again after 2, 4, 8 ... up to 60 seconds. No record (first start, a store of 5.5.0
  and earlier): no check, as before. The new variable `ORCHESTRA_DB_ACCEPT_BEHIND=<record>` (config.ts) accepts the
  older copy for one start and removes the record; a value that is not a positive integer stops the start. Not
  detected: the writes that a crash or a failed last sync loses after the last good handover. `BlobLock.nextEpoch`
  keeps the other metadata of the lock blob. New in `@orchestra/handoff` (the same files as Sand's): optional
  `Lock.handover` and `Lock.recordHandover`, options `handoverMark`, `acceptBehind` and `behindMaxMs`, exports
  `sqliteHandoverMark` and `BehindHandover`. No change to the lease times, the start order or the restore. Tests:
  `services/orchestra-control/test/handoff-record.test.ts`, and `sqlite-existing.test.ts` (the first handover of an
  existing store adds only the table `handoff_position`).
  Upgrade: no step. Do not set `ORCHESTRA_DB_ACCEPT_BEHIND` in the deploy profile; it is only for a restore that the
  log reports as behind the handover record. The deploy from 5.5.0 uses the stop of 5.5.0: a writer of 5.5.0 that
  started less than 1 second before its stop can lose its writes, as before. Rollback to 5.5.0: it ignores the table
  `handoff_position`, and its first writer removes the metadata `handover` of the lock blob (no check).
- Fix: the store handoff (docs/architecture.md, "The write gate" and "A last sync that fails"; a port of Sand's fix): two
  gaps that could lose acknowledged writes at a handoff of the writer role. (1) The writer stopped `write()` but did
  not wait for a write transaction that was open: a transaction of the store (`SqliteDb.tx`, `BEGIN IMMEDIATE` held
  across `await`) could commit after the last sync of Litestream, and the next writer did not get it. Now the writer
  closes a write gate before the last sync (at SIGTERM and when a different copy asks for the role): it waits until no
  transaction is open, then sets `PRAGMA query_only = ON`, thus each later write fails at once and reads continue. A
  write that starts after the gate gets 503 with `Retry-After` (`SqliteDb` changes `SQLITE_READONLY` to
  `UnavailableError`), not 500. (2) When the last sync failed, the writer released the lease anyway, and the next
  writer restored at once from an incomplete copy. Now it does not release the lease; the lease ends after its time
  with no renewals, as after a crash, and the log says so. `Handoff.release()` no longer throws after a failed last
  sync, thus the stop of the service continues (drain, close). The lease, renewal and retire times of the handoff use
  a monotonic clock (`performance.now()`), as Sand's copy. New option `closeGate` and export `closeSqliteGate` of
  `@orchestra/handoff`; new `openReplicatedDb` in `main.ts`. No change to the lease times, the start order or the
  restore. Tests: `services/orchestra-control/test/handoff-fence.test.ts`, `services/orchestra-control/test/handoff.test.ts`.
- Work: a promote by a person has the cause `person_promoted`. Before, each promote had the cause `lead_promoted`,
  also a promote by a person. `lead_promoted` is now only for Orchestra's promote of the item of a lead thread or of a
  delegated child, and `session_promoted` is for a promote by a worker session (`work_create`). The contract has
  `PROMOTE_CAUSES`. The web app shows the old `lead_promoted` rows as "promoted for a lead or by a person".
- Work: the submission of a dispatch has `branch: { prefix, repositories }`, the branch rule of the Sand session
  policy (table `session_branches`, written when Sand answers the create call). The list of work items also gives the
  submission. The item page and the **In review** card show the Sand session and, for each repository, a link to the
  pull requests from branches with that prefix (GitHub: search `head:<prefix>`; Azure DevOps: the pull request list).
  Sand 0.35.0 does not report the pull request or the branch of a session, so Orchestra cannot show the pull request
  itself. A submission from 5.5.0 and earlier has `branch: null` and shows only the session.
- Work: the pull requests that a Sand session opened (Sand 0.36.0; Sand 0.32.0 or later stays the
  need). Orchestra reads the event feed with `include=requests,pull_requests` and keeps each row
  `pull_request.opened` (table `session_pull_requests`, one row for each session, repository and number). When it
  polls a dispatch session, it also reads `session.pullRequests` of `GET /v1/sessions/<id>`. It keeps an entry only
  with an `https:` address. The submission of a work item has `pullRequests: [{ url, repository, number, head, base,
  draft }]`; the dispatch of an item, a lead thread child, `GET /v1/lead/delegations/{did}` and the lead tool
  `lead_delegation_get` have `pullRequests`; a **Review overdue** card (`timed_out`, `review`) of `GET /v1/needs-you`
  has the `submission` of its item. The item page, the **In review** card, the **Review overdue** card of **Needs
  you** and the child card of a lead thread show a link to each pull request. The links of the branch rule show only
  when no pull request is known (an older Sand, or a pull request that the session did not open through the Sand
  relay). `GET /v1/version` keeps `requires.sand` `>=0.32.0`.
- Docs: `docs/guide.md` wraps the `/healthz` line at 120 characters.
## 5.5.0

Sessions send a Sand session policy and route questions to the person, Orchestra shows open requests and session
limits, agents and people read the project memory, and a deploy can turn on the agent tools. Orchestra needs Sand
0.32.0 or later (it was 0.18.0). API 1. `GET /v1/version` gives `requires.sand.version` `>=0.32.0`.

- Sand S7 (platform ADR 0015, decision 4): each session that Orchestra makes sends `policy`. A dispatch try and a
  delegated child get `git: "push-branch"`, `branchPrefix: "orchestra/<work item id>/"`, `pullRequest: "open"` and the
  repositories of the project. A lead gets `git: "read"` and `pullRequest: "none"`. A project with no repository gets
  `git: "none"` and no repository. The prompt of a worker session names its branch prefix. Sand 0.33.0 accepts a
  create with no policy only for a time (`x-sand-deprecation: policy-required-next-minor`); a later Sand refuses it.
- Questions (Sand 0.33.0, E6): each session sends `questions: { route: "human" }`. Before, a question of the agent went
  to Orchestra (the default for a service), which does not answer questions, so the session waited for ever. Now the
  person who started the work answers it in Sand. Older Sand ignores the field.
- Dispatch: a permanent refusal of the Sand create call (a 4xx other than 408 and 429, for example
  `403 not_allowed` for a repository outside the list of the deployment or `400 policy_required`) holds the dispatch
  with the result `sand_<code>`, and the dispatch shows on "Needs you". Before, the dispatch tried again at each tick
  and ended as `start_failed` with no reason.
- Leads: a permanent refusal of the Sand create call (a 4xx other than 408 and 429) archives a new thread and
  answers `409 invalid_state` with the Sand code (`sand_<code>`), and makes a delegation `failed` with
  `resultState: "sand_<code>"` and the Sand message in `resultSummary`. Before, Orchestra tried the create again every
  5 seconds for ever, and the person saw only `503 unavailable`.
- Leads: the role prompt (`leadRolePrompt` v3) names the agent tools (`lead_delegate`, `lead_steer`,
  `lead_delegation_get`, `thread_rename` and the work tools) when the Sand relay is configured. Before, it said that the
  lead had no tool to delegate, also when the tools were there. Without the relay it still tells the lead to give the
  person the briefs.
- Web: a person with write access can edit the title, the description and the priority of a work item on its page
  (`PATCH /v1/projects/{id}/work/{itemId}`, which was there). The description is the brief of a dispatch session.
  Before, the web app made items with a title only and had no way to add a description.
- Deploy: the profile fields `sand.relayAudience` and `sand.relayCaller` (both or neither) set
  `ORCHESTRA_SAND_RELAY_AUDIENCE` and `ORCHESTRA_SAND_RELAY_CALLER`, so a deploy can turn on the agent tools
  (`POST /sand-relay/mcp`). Before, the deploy had no way to set them, and a deployed Orchestra had no agent tools.
- Docs: `docs/guide.md`, the steps from a deploy to the first dispatched work item. `docs/architecture.md` no longer
  says that project memory shows on the work-item page (no route reads it), and lists all the needs-you cards.
- Checks: the root `tsconfig.json` has `noUnusedLocals` (the web app had it), so `bun run typecheck` in CI also finds
  unused code. One unused variable in `WorkStore.claim` is removed.
- Dependencies (patch and minor): vite 8.4.2, @vitejs/plugin-react 6.3.1, lucide-react 1.91.0, jose 6.3.1,
  @pierre/diffs 1.7.3, @tanstack/react-virtual 3.14.34, dompurify 3.5.1, marked 18.4.1, remend 1.5.2,
  tailwind-merge 3.7.3. TypeScript stays on 5.9 (7.0 is a major release).
- Repositories: the list from `GET /v1/repositories` no longer fails when Sand adds a field (Sand 0.32.0 adds
  `outsideList`). Orchestra still passes only `fullName`, `private` and `pushedAt` to the web app.
- Web (found in a local walk through the guide): the item page has **Promote** for a proposed item, so the steps of the
  guide do not go back to the board. The item page says when Orchestra has no Sand connection and cannot start a
  session; before, **Start session** was not there and nothing said why. The work history shows the cause of each move
  in words (for example "promoted by a person"), not the API key (`lead_promoted`).
- Docs: `docs/guide.md` has a section on lead threads (step 8) and says that **Promote** is also on the item page.
  `docs/architecture.md`, "Run it locally", says what works without Sand. A test checks that the newest row of the
  README Compatibility table agrees with `GET /v1/version`.
- Project memory: `GET /v1/projects/{id}/memory` (any project member; newest first; `limit` 1 to 100 and `before`
  for the older entries, `{ items, next }`) and the agent tool `memory_list` (all kinds; `limit` 1 to 50) read the
  entries that agents add with `memory_add`. The project page (Overview) shows them under **Project memory**. The lead
  role prompt (`leadRolePrompt` v4) tells the lead to read the memory with `memory_list` before it plans. Before, no
  route, tool or page read the memory.
- Open requests (Sand 0.33.0, E4): the event feed reads the request rows (`include=requests`). Orchestra keeps the open
  requests of each dispatch try, lead session and child session (table `sand_requests`) and closes them at the answer,
  the cancel, the end of the prompt or the end of the session. The dispatch of an item, a lead thread and a delegation
  give `openRequests`. The item page shows **Waiting for your answer**, with a link to the session in Sand. The lead
  thread page shows it above the conversation, where the person answers. New needs-you cards `dispatch_question` and
  `lead_question`, only for the person who can answer. Sand 0.32.0 ignores `include=requests`: then there are no
  open requests, and the minimum stays Sand 0.32.0.
- Session limits (Sand 0.23.0, S5): a dispatch try and a delegated child send `limits: { timeoutSeconds: 43200 }`
  (12 hours, the lifetime of their agent tools). When Sand ends a session at a limit (`deadline` or `turn_limit`), the
  dispatch is held with that result and shows on "Needs you" (**Time limit reached** or **Turn limit reached**), and a
  delegation becomes `failed` with `resultState` `deadline` or `turn_limit`. Before, Orchestra settled such a
  dispatch as `cancelled` and gave no reason.

## 5.4.0

Orchestra's image is in the GitHub Container Registry, not Azure Container Registry (platform ADR 0016). API 1, no
change to the service; it needs Sand 0.18.0 or later, as 5.3.0.

- Release: the workflow builds `ghcr.io/nquandt/orchestra-control:v<version>` (Docker buildx, linux/amd64, provenance and
  SBOM off) and pushes it with the workflow token (`packages: write`, `docker/login-action` to `ghcr.io`). The image is
  public: the container app pulls it with no credential, and the app has no registry entry or AcrPull role.
- Deploy: `scripts/deploy-orchestra.ts` no longer makes an Azure container registry, assigns AcrPull or runs `az acr`
  (login, show, repository). A missing image is built with `docker buildx build --push` after `docker login ghcr.io`.
  The profile field `registry` is ignored (an old profile still parses); the owner can remove it from the secret
  `ORCHESTRA_DEPLOY_PROFILE`. The Azure registry `orchestra<hash>` in `rg-orchestra` is no longer used and can be deleted.
- Docs: the README and `docs/architecture.md` describe GHCR.

## 5.3.0

The deploy never runs `az acr build`: a missing image is built locally with Docker buildx, or the release
workflow builds it. API 1, no change to the service; it needs Sand 0.18.0 or later, as 5.2.x.

- Docs: `docs/design/orchestra-6.md` no longer cites file paths of the private archive or private work items;
  a deploy test uses a neutral registry name.

- Deploy: `scripts/deploy-orchestra.ts` never runs `az acr build` (an ACR Task, billed). A tag that is not in the
  registry (or no `--image-tag`) is built on the machine of the deploy with `docker buildx build --push` (linux/amd64,
  `images/orchestra/Dockerfile`, as the release workflow) after `az acr login`. Without Docker buildx the deploy stops
  and names the release workflow (`gh workflow run release.yml --ref v<version> -f tag=v<version>`) or Docker. The new
  flag `--build local|none` (default `local`); the release workflow deploys with `--build none`, so a missing image
  fails its deploy. An image in the registry is used as before.

- Docs: the README and `docs/architecture.md` match the public repository: 5.2.x in the compatibility table, a manual
  release run needs `--ref v<tag>`, the history and V4 are in a private archive, the deploy uses the image the
  workflow built, and the
  profile's required fields.

## 5.2.1

The first release from the public repository nquandt/orchestra. API 1, no change to the service; it needs Sand 0.18.0
or later, as 5.2.0.

- Release: every setting of the environment `poc` is a secret (`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`,
  `AZURE_SUBSCRIPTION_ID`, `ORCHESTRA_DEPLOY_PROFILE`, `PLATFORM_STATUS_KEY`, `PLATFORM_DASHBOARD_IDS`,
  `PLATFORM_DASHBOARD_URL`, `PLATFORM_DASHBOARD_AUDIENCE`), so that the public run logs show no Azure ID or name.
  Variables of the same names still work.
- Release: the image `orchestra-control:v<version>` is built on the GitHub-hosted runner (Docker buildx, layers in the
  GitHub Actions cache) and pushed to Orchestra's registry, never with `az acr build` (ACR Task time is billed). The
  deploy finds the image and builds nothing. A tag in the registry is not built again.

Rollback: run `release.yml` by hand with the tag `v5.2.0`.

## 5.2.0

The platform dashboard (platform ADR 0009), optional and additive. API 1, no breaking change; it needs Sand 0.18.0 or
later, as 5.1.0.

- Platform dashboard (platform ADR 0009), optional: the service answers the dashboard over iroh (ALPN
  `platform/status/1`) when it has `PLATFORM_STATUS_KEY` and `PLATFORM_DASHBOARD_IDS`, with its version, `requires`
  and checks of the database and the replica. It calls no other product and never stops the service. New optional
  dependency `@number0/iroh`. The deploy gives the app those settings when its environment has both (the key as a
  Container Apps secret). The release workflow registers each deploy with the dashboard when the variable
  `PLATFORM_DASHBOARD_URL` is set, and never fails because of it.
- Operator: nothing until you want the dashboard. Then: README, "The platform dashboard".

Rollback: run `release.yml` by hand with the tag `v5.1.0`. The status key is a secret of the container app that 5.1.0
ignores.

## 5.1.0

The first phase of the Orchestra 6 plan (`docs/design/orchestra-6.md`, section 11.1): clear the ground. API 1, no
breaking change; it needs Sand 0.18.0 or later, as 5.0.x.

- Removed: the code graph (the `/v1/projects/{id}/graph/*` routes, `ORCHESTRA_CODE_GRAPH_DIR`, the indexer
  `scripts/code-graph-indexer.ts` and its tests). It was never deployed (no storage), and had no UI and no agent tool.
- Removed: the Knowledge and Code placeholder tabs of a project. An old link to one opens the project.
- Store: the unused tables `agent_intents`, `lead_intents` and `lead_item_receipts` are exported, then dropped, once
  (new: `services/orchestra-control/src/archive.ts`, and the tables `migrations` and `wake_state`). The rows go as
  JSON lines to the container `archive` of the store's storage account (`<prefix>st<hash>` in `rg-orchestra`), blobs
  `5.1.0/agent_intents.jsonl`, `5.1.0/lead_intents.jsonl` and `5.1.0/lead_item_receipts.jsonl`; the step reads each
  blob back and checks the line count before the drop. A failed export keeps the table and tries again each minute.
  A local SQLite file uses the folder `archive/` next to it (or `ORCHESTRA_ARCHIVE_DIR`); with no archive, the tables
  are kept.
- Wake pings: `GET <Sand URL>/healthz` (no auth) at start, at once on a person's request after 240 s with no ping, and
  every 240 s while a person's request is at most 600 s old or a dispatch is live (requested or active, changed in the
  last 30 min). Else none, so Sand and Orchestra scale to zero. The Sand URL is the one the deploy already sets
  (`ORCHESTRA_SAND_URL`, from the profile's `sand.url`). `ORCHESTRA_WAKE=off` turns the pings off;
  `ORCHESTRA_WAKE_INTERVAL_SECONDS`, `ORCHESTRA_WAKE_IDLE_SECONDS`, `ORCHESTRA_WAKE_TIMEOUT_SECONDS` and
  `ORCHESTRA_WAKE_RUN_SECONDS` change the times. The log line is `orchestra-control: wake (<reason>): sand <status> in
  <ms> ms`.
- Reconcile on wake and on read: at start, and before a person reads the Inbox (`/v1/needs-you`), work or dispatches
  (at most once in 15 s), the item time-outs are applied and the dispatches are checked (due retries, start limits,
  stops, and the state of each active dispatch read from Sand). The 60 s sweep stops while the service sleeps; now a
  time-out that passed while it slept is applied at the next start or read.
- Deploy: the deploy makes the container `archive` and sets `ORCHESTRA_ARCHIVE_CONTAINER`. No operator step.
- Docs: `docs/architecture.md` fixed (stale paths of the Sand repository, the test command, the boundary and deploy
  sections) with the new sections "Wake pings and reconcile" and "Dropped tables and the archive".
- Tests: the export-then-drop step (count check, runs once, kept on failure; SQLite, and PostgreSQL with
  `ORCHESTRA_TEST_POSTGRES`), the wake schedule on a fake clock, reconcile on wake and read, and a boot test that
  starts the service as the image does.

Rollback: run `release.yml` by hand with the tag `v5.0.0` (a redeploy of the 5.0.0 image). Nothing else is needed:
5.0.0 makes the three tables again, empty, and does not use them; it ignores `migrations` and `wake_state`, and the
archive container. The rows stay in the archive blobs; to read them, `az storage blob download --auth-mode login
--account-name <account> --container-name archive --name 5.1.0/<table>.jsonl --file <table>.jsonl`. A later deploy of
5.1.0 or newer does not export again (the steps are recorded): the empty tables of 5.0.0 stay until a person drops
them.

## 5.0.0

The first tagged release of Orchestra v5, and the first that deploys alone.

- Deploy: Orchestra has its own container registry in `rg-orchestra` (`orchestra<hash>`; the deploy makes it when it
  is missing and gives `orchestra-id` AcrPull on it). The deploy refuses a registry whose name does not start with the
  prefix, or that is not in the resource group: the image no longer comes from Sand's registry. New flag
  `--skip-entra` for the release workflow. A tag is built once: a redeploy uses the image in the registry.
- Release: the workflow `release.yml`. A tag `v<version>` tests, builds `orchestra-control:v<version>` in Orchestra's
  registry and deploys to the POC; a manual run redeploys a tag. It signs in as the Entra app `orchestra-deploy`
  (environment `poc`, Contributor on `rg-orchestra` only).
- API: `GET /v1/version` (no sign-in) gives `{ version, api, requires }`. The service version (`/healthz`,
  `/v1/config`, the MCP server info) and the web app version are now the root `package.json` version (was `0.1.0`).
- README: a "Compatibility" section. Orchestra 5.0.x needs Sand 0.18.0 or later (Sand API 1); it does not call Agent
  Plane.
- Operator: no step for a person. The old AcrPull of `orchestra-id` on Sand's registry is no longer used and can be
  removed.
