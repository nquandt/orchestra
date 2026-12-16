# Orchestra screens v4.4: the locked set of 2026-12-16

This folder is a snapshot of the screen design set v4.4. The owner locked it on 2026-12-16 as the target of the web UI adoption. Do not edit these files. When the design changes, add a new dated folder next to this one, with a "Changes from v4.4" list in its README. The set of 2026-12-15 is in the platform repository (`docs/design/orchestra-screens/2026-12-15/`).

## Contents

- `png/`: one render of each artboard, 1440 x 900 unless the board is wider. Each screen has a `-dark` and a `-light` render. Read these first.
- `System.dc.html` (`png/System.png`): the 24 shared components with their states and sizes. Every screen uses only these components.
- `Palette.dc.html` (`png/Palette.png`): the tokens for dark and light, their `tokens.css` names, and the contrast table.
- `Decisions.dc.html`: the decisions below.
- `AnswerItems.dc.html`: the typed items that the lead can show (proposal, not built).
- `*.dc.html` and `canvas.json`: the design canvas source. These files need the canvas runtime to render. You can read them as HTML for the exact sizes, colours, words and sample data.

All names, repositories and work items in the set are made up.

## How the set was made

1. v1 (2026-12-15): the first agreed drafts.
2. v2: v1 with a corrected palette and a light mode.
3. v3: a sleeker, flatter pass.
4. v4: the best parts of v2 and v3 according to the owner's notes, made into one system.
5. v4.1 to v4.3: changes to the status form: first tinted flags, which the owner rejected, and then icons. v4.3 also added the middle-dot separators and the filter buttons.
6. v4.4: the status glyph at the start of each row.

## Decisions

| Note | The owner said | v4.4 does | Source |
|---|---|---|---|
| 1 Start | Use the v2 layout. In the text box, v3's borderless dropdowns, not chips. | v2 layout: centred greeting, composer, then Waiting for you and Recent. The composer holds borderless dropdowns (project with its tile, kind, model, thinking). Key caps for / Enter Shift+Enter under it. | v2 + v3 |
| 2 Inbox | Use v3. | v3 list and preview. The Needs you · Updates · All tabs become a segmented group with counts; Snooze and Done carry key caps. | v3 |
| Left sidebar | Use the v2 sidebar on all screens. | v2 sidebar on every screen: icons for Inbox and My threads, project tiles, the amber Inbox count, avatar and settings at the foot. New thread uses the field fill and a key cap. | v2 |
| Status | First the tinted flags of v2; the owner rejected the tints. Then: the glyph at the row start for a quick scan; the word at the right. | Status: glyph at the row start for a quick scan; word at the right. One Status component: a glyph per state (solid dot, half ring, three-quarter ring, check, cross, ring, dashed ring, ring with dash) in the state colour, no fill, no pill. List rows, board cards and item headers (Inbox, My threads, Project threads, Start, Overview, Work in flight, board cards, agent lists, the work item page and the flyout) start with the 14 px glyph before the title; the word label in the state colour stays in the fixed right column (on cards at the right of the foot). Property rows, History and result rows keep the 12 px glyph plus the word. The -bg fills leave the status; only --warn-bg stays, for the lead question block and the Inbox count. Labels stay dot + text; the lead question keeps its tint and its dot. | v2 icons; tints rejected by the owner |
| Lead question | The flatter v3 block. | v3 block kept as the only tinted block: tint, small header with the dot, primary plus plain button. The optional answer is a standard text input. | v3 |
| Composer and text boxes | v2 contrast: a slight grey fill, not only an outline, on all of them. | New --field fill plus the control border on every composer, input, search box and comment box. Focus brightens the border only. Dropdowns inside take --field-hover on hover. | v2 + new |
| 5 Overview | Use v3. | v3 hairline sections. Work in flight and Repositories show a Status (Running 4 min, CI failing) instead of grey text; repos carry the branch icon; the ask box has the field fill. | v3 |
| Filters | Joined segmented groups; then the v2 My threads bar: a segment group followed by quiet filter buttons. | A segmented group (track with the field fill, chosen segment raised) for the main kind or view and for tabs and short choices. Every secondary filter on a list or board is a ghost filter button with a 14 px icon and a label (State with the filter icon, Project with the folder icon, Assignee, Label, Repo, Started by, Visible to). Each opens a menu; when set it shows its value (State: Needs you) and an x clears it. | v2 |
| Meta separators | Counts and facts in summaries are joined by a middle dot. | Page headers, list second lines and cards join counts and facts with " · " (8 threads · 4 projects, Billing · PR #218 · review requested), never with in or commas. | new |
| 7 Work board | Mostly v3, with the small icons and flag-style labels restored. | v3 columns and flyout. Cards regain the avatar, PR icon and labels as dot plus coloured text; the right of each card is a Status. State, Assignee, Label and Repo filter buttons and Display get their icons; Board/List is a segmented group with icons. | v3 + v2 |
| 8 Work item page | v2: condensed, not busy. Compact property list, tight rows. | v2 order and density. Title row carries the actions. Properties are a two-column list of 28 px rows between hairlines (6 properties in 84 px). Threads and agent runs are list rows with a Status. | v2 + new |
| 9 Project Settings | v3 fits better; replace the radio buttons. | v3 layout. Tracking mode keeps option cards because each choice needs a description; every other choice (thread kind, agent runs, thinking) is a segmented group. Model is a dropdown. | v3 + new |
| 10 My preferences | Use v3. | v3 hairline lines with segmented groups; inbox events stay switches. Scope and Group by are dropdowns. | v3 |
| 11 Command menu | Keep icons; shortcuts as key caps per key, in sequence, small and quiet; the same caps everywhere. | v2 icons on every row. Shortcuts are one key cap per key, with then between steps of a sequence ([G] then [I]). The same cap is used in the sidebar, buttons, dialogs and the footer. | v2 + new |
| 12 New work item | Use v2. | v2 layout: project dropdown and crumb at top, large title, brief, properties, footer. Properties use the composer dropdowns (glyph, avatar, label dot) instead of chips, so the dialog matches Start. Create more is a switch. | v2 + v3 |
| 13 Smart command menu | Actions from what you type: an inline preview card, filled in and ready to confirm. | The v4 Command menu in four states: Navigate (pages, items, threads, PRs, each with an icon and a key cap); Action preview (the typed text stays at the top, the words that set a value are underlined, an action card with editable dropdowns and Create Ctrl Enter); Bulk preview (Move 3 work items, each row In review to Done, Confirm); no match (related rows, then Ask the lead with Tab or Ctrl Enter, using the page as context). | new |
| 14 Ask panel | A side chat that keeps your place. | Ctrl J opens Ask: 400 px over the page at 1440, a column beside it from 1920 (the board narrows). The head names the page context. The lead answers with typed answer items; Show on board filters the page and leaves a dismissible chip, Filtered by the lead. | new |
| 15 Answer items | Typed items the lead can present. | Reference, Card (work item, PR with checks, agent run), Result list with a page action, Spotlight, Proposal, Question, Mini view. They are the same components as the palette action preview: one action registry serves the palette, the panel and the full thread. | new |
| 16 Agents as coworkers | Agents are coworkers with a sponsor. | An agent has a name and a square avatar with a spark (people are circles), the same name everywhere, no bot pill; its hover card says Agent · sponsored by. Every agent action has one accountable person: an item has an Owner (a person) and Assignees (people or agents); assigning an agent starts or queues a run, shown as a Status. History and Inbox say Nightly deps merged #96 · for Sam Ito as Status rows. Agent work cannot approve itself: a PR shows Made by · reviewed by, or a Needs a human review Status. Board filter Everyone \| People \| Agents; Mine includes the agents you sponsor. A Team page lists people and agents; each agent has a profile. | new |
| General | Consistency is key: one well-considered system, not a collage. | A System artboard defines 24 components; every screen uses only those. One type scale (12, 13, 18, 22), two weights, radii 4/6/8/10, one hover, one selected, one focus mark. | new |

## Layout rules (kept)

- The project chrome (48 px header, 36 px tabs) is anchored to the panel's left edge and the same on every tab, so it never moves.
- Scroll gutters are reserved (scrollbar-gutter: stable), so content does not shift when a list grows.
- One focus mark: a 2 px --ring at 2 px offset on keyboard focus only. A focused text field or composer only brightens its border.
- Centred widths: reading 760, list 1120, wide 1600. Inbox is a tool page: a 400 px list and a preview.
- Panes: a side column from 1440 (thread context, work item flyout); from 1920 a thread or item opens as a second pane with a drag handle.
- A short thread sits at the bottom, right above the composer.
- Icons: 16 in the sidebar and menus, 14 in buttons and bars, 12 in tags. Not on confirm or cancel buttons.
- Automations stays a fifth project tab marked proposal; the owner has not decided on it.

## Build state

The UI adoption runs in slices (S1 foundation, then S2 shell, S3 lists, S4 thread, S5 work, S6 overview and settings, S7 command menu). The smart command menu actions, the Ask panel, the answer items and agents as coworkers are design direction. They are not in the adoption slices.
