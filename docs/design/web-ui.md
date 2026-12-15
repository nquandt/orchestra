# Orchestra web UI: one click, one key or one command

Status: approved by the owner (2026-12-15). Orchestra builds it in three parts (below). Each part is its own pull
request.

## The rule

Every day-to-day action is **one click, one key shortcut or one command-menu entry** away. Two clicks are allowed
only for secondary things: project setup (repositories, members, lead settings) and user settings.

Day-to-day actions are: open a project board, open a chat, start a chat, create a work item, promote, start a session,
mark done, return, cancel, open a pull request, answer a question from an agent, archive a chat, see what needs me.

The model for this is Linear (sidebar, command menu, single-letter verbs, peek panel) and Amp (an agents list that
puts the threads that wait for a person first, `j`/`k`/`Space`/`Enter`/`e` on that list).

## Rules for all parts

1. Each row, card and chat has a visible keyboard focus. `j`/`k` (and the arrow keys) move it, `Enter` opens,
   `Space` peeks, `Esc` closes the peek or goes back.
2. Single-letter verbs act on the focused item. The same keys work on the board, in lists and in the peek panel.
3. `Cmd/Ctrl+K` opens the command menu. It is contextual: the actions of the focused item come first, then
   navigation and create.
4. Each command-menu entry shows its shortcut, so people learn the keys from the menu.
5. Shortcuts do nothing while the focus is in a text field (except `Cmd/Ctrl+K`, `Esc` and the composer keys).
6. The state of an agent session is always visible as a dot **and** a word (running, waiting for you, failed,
   done, cannot open). Never color alone.
7. Opening an item does not lose the board: the peek is a right side panel. The full page is `Enter` in the peek.
8. Archive and dismiss are one key, so the lists show only the current work.
9. Filters and display options that a person sets are kept per person in the browser.
10. No browser dialogs (`alert`, `confirm`). A destructive one-key action (cancel) shows an undo toast for 8
    seconds instead of a confirmation.

## Part 1: the shell (sidebar, account menu, command menu, shortcuts)

The left sidebar replaces the icon rail plus the chat list. From the top:

- **New chat** button (`n`).
- **Needs you**, with a count badge: questions from agents, failed sessions, items in review, returned items. A click
  opens the Needs-you view (the cards that are now on the home page).
- **Chats**: the chats of the person, the ones that wait for the person first, then by last activity. A status dot
  and word on each. `e` on a focused chat archives it.
- **Projects**: every project of the person, listed directly. A click opens the project board. Each row shows the
  number of running sessions. On hover a gear icon opens the project settings. The Projects listing page stays only
  for "New project" and archived projects (reachable from the command menu).
- **Footer**: the account button (avatar or initials). A click opens a menu: Settings, Keyboard shortcuts (`?`),
  Theme, Sign out. This replaces the Settings icon in the rail. Today the account button at the bottom left does
  nothing when clicked: that is the defect to fix.

The sidebar can collapse (`[`), and its state is kept. On a narrow screen it is a drawer.

**Command menu** (`Cmd/Ctrl+K`):

- Create: New chat, New work item (in the current project), New project.
- Go to: each project board, each chat (by title), Needs you, Settings, Project settings of the current project.
- The actions of the focused item (part 2 and part 3 add them through the same registry).
- Prefix filters: `p ` projects, `c ` chats, `w ` work items, `>` commands only.

**Global shortcuts**:

| Key | Action |
|---|---|
| `Cmd/Ctrl+K` | Command menu |
| `?` | Shortcut sheet |
| `n` | New chat |
| `c` | New work item in the current project |
| `g` then `n` | Needs you |
| `g` then `c` | Chats |
| `g` then `p` | Projects (focus the first project in the sidebar) |
| `g` then `s` | Settings |
| `1` to `9` | The board of the n-th project in the sidebar |
| `[` | Collapse or open the sidebar |

Build one small shortcut and command registry (a pure module with tests): an entry has an id, a label, the keys,
the context where it applies and a run function. The command menu, the shortcut sheet and the key handler all read
the same registry. Parts 2 and 3 register their actions in it.

## Part 2: the board and the work item peek

**Board readability**:

- Columns: Proposed, Ready, In progress, In review, Done. Cancelled is hidden by default (a display option shows
  it). Done shows the last 7 days by default.
- A card shows: the title (at most 2 lines), then at most four small chips: priority (only if not 0), the session
  state dot and word, the pull request state (open, CI failed, merged) and the repository. No description and no
  "0 dependencies" chip (show dependencies only when there are some).
- On hover or focus, a card shows the one next action as a button (Promote, Start session, Done) and a `...` for the
  rest. The list of buttons under every card goes away.
- A `+` at the top of the Proposed and Ready columns creates an item there (inline title field, `Enter` saves).
- Use more contrast between the column background and the cards, and a column header with the count.

**Work item keys** (on the focused card or in the peek):

| Key | Action |
|---|---|
| `Space` | Open or close the peek panel |
| `Enter` | Open the full item page |
| `r` | Promote (proposed to ready) |
| `s` | Start a session (ready) |
| `d` | Done (in review) |
| `Shift+R` | Return (in review) |
| `o` | Open the first pull request |
| `Backspace` | Cancel, with an undo toast |
| `e` | Edit the title and description |

**Peek panel** (right side, the board stays visible): the title, the state, the one next action, the pull request
links, the description, and the session (the last agent message, a question that waits for an answer with its
answer box, the transcript behind a toggle). `Enter` opens the full page.

## Part 3: the chat view

- The transcript: the person's messages and the lead's answers are the main content. Tool calls and thoughts are
  one line each, collapsed; a click opens one. Child sessions (delegations) show as one step each, with their state
  dot and word, and a click opens the child in the peek panel.
- The composer is always at the bottom and keeps its height. `Enter` sends, `Shift+Enter` adds a line.
  `Esc` twice stops the lead (with an undo toast if the API allows it, else a short confirmation inside the page).
- A question from the lead (an open request) shows above the composer with its answer box, and the chat is first in
  the sidebar until it is answered.
- The chat header: the title (click to rename), the project, the state, and a `...` with Archive and Stop.
- Keys in the chat list (sidebar): `j`/`k`, `Enter`, `e` archive, `Space` shows the last message under the row.

## Out of scope

A server API change is out of scope for parts 1 and 2 unless an action has no call today; then the pull request says
so and adds the smallest call. Search across all work items (`/`) and multi-select (`x`) come later.
