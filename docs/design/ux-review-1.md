# UX review 1: Orchestra web 5.12.0

Date: 2026-12-15. Orchestra 5.12.0 with live data, Chrome at 1440x900, sidebar expanded. Pages: the app root, a project board, the work item flyout, three answered chats, New chat, the project Chats and Settings tabs.

The review looks at four things: what the words mean (semantics), how many steps a daily task needs (ergonomics), what the screen shows (layout), and what fails without a message.

## Summary

The board and the sidebar are in good shape after 5.12.0. The chat is the weak part: a person sees internal text, the lead cannot do the work that its name promises, and a chat makes work items that nobody asked for. The words "chat", "thread", "lead" and "session" mix in the UI.

## Findings

Priority: P0 breaks the main idea of the product, P1 costs time or trust each day, P2 is polish.

| # | P | Area | Finding | Fix |
|---|---|---|---|---|
| 1 | P0 | Lead | The lead has no Orchestra tools in this deployment (the relay is not set). It cannot delegate, read the board or make work items, so it answers from old files in the repositories. | Turn on the agent tools (guide.md, step 3). Until then, the chat header says "This lead cannot delegate here" in one line. |
| 2 | P0 | Chat | The first message in each chat is the full role prompt of the lead (about 40 lines), shown as if the person wrote it. The person's request is at its end. | Show only the person's request as their message. Put the role prompt behind a "Lead instructions" toggle in the chat menu. |
| 3 | P0 | Work | Each chat makes a work item in "In progress" with the chat title ("What is on the board now?"). The item says "No session has started yet", although the chat ran, and it has no link to the chat. A question is not work. | A chat makes no work item. A lead makes items with `work_create` (proposed). A chat started from an item links to that item, and the item shows its chats. Clean up the items that chats made. |
| 4 | P0 | Words | The UI uses "chat", "thread" ("Thread title (optional)"), "lead" ("Give the lead a goal…", "Your lead settings") and "session" ("Live Sand session · idle") for related things. | One vocabulary (below). Keep "thread" and "session" in the API only. |
| 5 | P1 | Chat | A tool call of an MCP server shows as `write xd://mcp__default_call_tool`, 15 times in one chat. The person cannot tell what the lead did. | Show the server and tool name and a short argument summary. Group repeats ("Searched work items ×12"). |
| 6 | P1 | Chat | A question chat clones all 7 repositories before the first answer: 8 setup lines and a slow start. | Fold the setup into one step ("Preparing: 7 repositories, 40 s") that opens on click. Later: clone on first use. |
| 7 | P1 | Shell | "Reload" on the "new version" banner opens the app root and loses the current page. | Keep the hash route on reload. |
| 8 | P1 | Shell | The app root shows two headings ("Chats", "Needs you") and "Select a chat from the list to open it." Nothing to do there. | Home = Needs you plus the five newest chats, or open the last page. |
| 9 | P1 | Work | Item briefs show raw Markdown (`##`, backticks, `**`, list dashes). Briefs are long, so this costs much reading. | Render Markdown (no raw HTML), with a "Show more" fold after about 12 lines. |
| 10 | P1 | Project | The project Chats tab shows "Your chats are in the left list", a "Your lead settings" toggle and a composer at the bottom. | Either list the project's chats (mine and shared, with state and time) above the composer, or remove the tab and keep New chat. |
| 11 | P1 | New chat | New chat from the sidebar starts in Workspace, also when the person is on a project page. The project select is wide and the composer is narrow, not aligned. | Default to the current project. One column: project, then the composer, same width. |
| 12 | P2 | Composer | The controls "GPT-6 Luna", "Auto" and "think: high" have no labels. "Auto" does not say what it is. | Short labels or tooltips: Model, Approvals, Thinking. |
| 13 | P2 | Flyout | "Edit" and "Cancel work item" are side by side under the brief. | Put cancel in the item menu, away from Edit. |
| 14 | P2 | Settings | Each repository takes three lines ("Base branch override: none", "Repository default: main", "Verified with Sand") and a large Remove button. | One line per repository: name, branch, a check mark; Remove in a row menu. |
| 15 | P2 | Settings | The empty project memory says "Agents add entries with the memory_add tool." Tool names are internal. | "Agents add notes here when they learn something about the project." |

## New chat is the home page

The owner compared New chat with the Claude app, opencode and Linear: their start page is one centered composer, and everything else is secondary. Orchestra's New chat today is a page title, a wide project select, a separate title field and a small box with "Start chat". Findings 8 and 11 come from the same cause. One design fixes all three. The layout follows Linear most closely.

- **One page.** The app root, New chat (`N`) and a project's Chats tab open the same start page. Only the project preset changes.
- **Center.** A short greeting with the person's first name, then one composer, about 720 px wide, in the upper middle of the page. The composer has focus on load. No title field: the lead names the chat (`thread_rename`), and the person can rename it later.
- **The composer's bottom row holds the choices** (as in Linear). On the left: the project (folder icon and name; Workspace only at the app root), then the model and thinking level ("GPT-6 Luna · High"). On the right: attach (`+`) and send. Nothing sits outside the box except the base branch, in muted text, when the project has one repository.
- **`/` and `@` in the composer** (as in opencode). `/` opens commands: `/new`, `/project`, `/model`, `/detail` (compact, detailed, verbose), `/rename`. `@` adds context: a work item (`@` then its title), a repository, or a file path in a repository of the project. Each mention shows as a chip and goes to the lead as a reference, not as pasted text. The placeholder names both: "Describe a task or ask a question. / for commands, @ for context".
- **Below the composer: what waits, then starters.** First the chats that wait for the person (state word in color, then the title, as in the Claude app), then the three newest chats. Each row opens the chat. A person with few chats sees three starter cards instead (as in Linear), which the person can close for good:
  - "Plan a feature": the lead splits a goal into proposed work items.
  - "Ask about the board": what is ready, what is blocked, what to do first.
  - "Review open pull requests": the lead reads the open pull requests of the project and reports.
  A card fills the composer with a prompt to edit; it does not send.
- **Keys.** Enter sends, Shift+Enter makes a new line, `Ctrl+K` opens the project picker, Esc leaves the field.
- **Send.** The page changes at once to the chat view with the person's message and the setup step. It does not wait for the server.

## Vocabulary

| Word in the UI | Meaning | Do not use |
|---|---|---|
| Chat | A conversation of one person with the lead of a project. | thread, lead thread |
| Lead | The agent that answers in a chat, plans and delegates. | orchestrator |
| Task | A piece of work that the lead gives to a child agent. Shown as a step in the chat. | delegation, child session |
| Work item | A card on the board. | issue, ticket |
| Agent run | The run of an agent for a work item or a task, with a state and a transcript. | session, Sand session, try |
| Pull request | The result of an agent run that changed code. | submission |

## Next

The fixes go on the board as work items, in the order of the table. Findings 1 to 4 come first. Findings 2, 5 and 6 also need the chat detail levels (compact, detailed, verbose).
