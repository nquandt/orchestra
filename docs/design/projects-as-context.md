# Projects as context: a workspace per person, shared chats, and a project that can explain itself

Status: direction from the owner (2026-12-15); the decisions below are the coordinator's recommendations, which the
owner accepts by default. Orchestra builds it in phases A to G, after the web UI parts of `web-ui.md`.

## The idea

A project is a **context bucket**. It holds what the team learned and decided during research, decisions,
implementation, review and the ongoing development loop. A person can open a project and ask an agent "why did we do
this?" or "how does this work?" and get an answer that cites that context. A good answer can become context too, so
the next person with a similar question finds it.

Work often starts before a project exists: an idea, a chat with an agent, a proof of concept. Each person has a
**workspace**: a personal project for that work. When a proof of concept becomes a project, its chats move into the
project with their history, so the team can trace the project back to the conversations that grew it.

Chats are **private** (a person's own bubble) or **shared with the project**. Only shared chats and promoted context
become project context.

## What exists today

- `projects`, `project_members` (roles), `project_repos`: a project has members and bound repositories.
- `leads` and `lead_threads`: each person has a private lead in each project; a chat is a lead thread.
- `project_memory_entries`: short notes that agents add with `memory_add` and read with `memory_list`.
- `work_items`, `work_submissions`, `session_pull_requests`: the work and its pull requests.

What is missing: a personal project, a visibility on a chat, a way to move a chat with its history, kinds and sources
on context entries, and a way to ask the project.

## Decisions

1. **Workspace project.** A new column `projects.kind` (`project` or `workspace`). Orchestra creates one workspace for
   a person at the first sign-in (unique per tenant and owner; the same create-once key as `client_project_id`). A
   workspace has one member (its owner), cannot be archived and cannot get members. Its repositories live in Orchestra (decision 12),
   so a proof of concept can keep code without a GitHub or Azure DevOps repository. The sidebar shows it first, as "Workspace". "New chat" uses the workspace when the
   person does not pick a project.
2. **Chat visibility.** A new column `lead_threads.visibility` (`private` or `project`). The default is `private`. In
   a workspace it is always `private`. "Share with project" (one key in the chat, `Shift+S`) sets `project`; the owner
   can set it back to `private`, which removes it from the project context again. Project members read a shared chat
   through Orchestra (the transcript that Orchestra already serves for a lead thread), read only. They do not need to
   see the Sand session.
3. **Move a chat.** "Move to project" moves a thread, its delegations, the work items that it created and the memory
   entries that it added into another project where the person has the write role. "New project from this chat"
   creates the project, then moves the chat. A new table `context_moves` (thread id, from project, to project, person,
   time) keeps the provenance, and the chat header shows "Started in Workspace on <date>". The Sand session does not
   move; only Orchestra's records change. A move into a project whose repositories differ from the old ones starts
   the next turn of the lead with the new repository list in its role prompt.
4. **Context entries.** `project_memory_entries` gets `kind` (`note`, `decision`, `change`, `answer`), `source_kind`
   and `source_ref` (a thread, a work item or a pull request URL) and `visibility` (`project`, or `private` for an entry
   from a private chat). `memory_add` takes an optional kind. When a person marks a work item done, Orchestra adds a
   `change` entry: the title, the brief, the pull request URLs and the last agent result. The lead role prompt tells
   the lead to record decisions with kind `decision`.
5. **Ask the project.** A chat mode "Ask" (key `?` is taken; the command menu entry "Ask the project", key `a`) starts
   a read-only lead thread with a short role prompt: answer from the project context, cite the sources, and do not
   delegate or push. It gets one new tool, `context_search`, which searches the context entries, the shared chats'
   titles and summaries, and the work items of the project. The search uses SQLite FTS5. Check FTS5 on sqliteless
   (Hrana) first; if it is not there, use a plain `LIKE` search for phase E and open an issue in nquandt/sqliteless.
6. **Save an answer.** Under an answer of an Ask chat, "Save to project" (one key, `Shift+S`) adds an `answer` entry
   with the question and the answer and a link to the chat. `context_search` ranks saved answers first, so the next
   similar question shows the earlier answer.
7. **Privacy rule.** A search, an Ask answer and the project context never include a private chat or a private entry.
   The Ask agent runs as the person who asks and sees only what that person may see.

## Connections and evidence

Agents and projects use connections: MCP servers (through Switchboard or a profile), connectors, repositories, models.
A decision is only as good as the data behind it, so Orchestra records which connections a session had, what the
agent read through them, and which transcript led to which decision.

8. **Project connections.** A project lists its connections: each MCP server (name, gateway and path, never a secret),
   connector and repository that its sessions get, with who added it and when (in the audit). A session of the project
   gets exactly that list in its session policy; a change to the list is an audit row.
9. **Session record.** When Orchestra starts a session, it stores a snapshot of what the session had: the
   connections, the repositories, the harness, the model and the policy (`session_context` table). When the session
   ends, Orchestra stores its tool calls as rows (`session_tool_calls`: tool, MCP server, a short summary of the
   arguments, the transcript sequence number, the time). The rows have no secret values and no full results.
10. **Transcript archive.** Sand deletes a transcript when its retention time ends. So Orchestra archives the
    transcript of each session of a project (lead chats and delegations) when the session ends: JSONL in Azure Blob,
    one blob per session, with its index row in SQLite. A transcript keeps the visibility of its chat: private stays
    private. Moving a chat (decision 3) moves the visibility check, not the blob.
11. **Evidence links.** A context entry (decision 4) can point to a transcript span: `source_ref` is the session id
    plus a sequence range. The lead and the Ask agent record a `decision` entry with its span. An Ask answer cites
    entries and spans, and a new tool `transcript_read` (session id and range) lets it read the evidence. The tool
    checks the same privacy rule (decision 7). So "why did we do this?" leads to the decision, the chat that made it,
    and the data that the agent read through its connections at that time.

## Workspace repositories

12. **Workspace repositories live in Orchestra.** A workspace does not bind GitHub or Azure DevOps repositories by
    default. "New repository" in a workspace makes an Orchestra-hosted repository: a git bundle in Azure Blob (one
    blob for each saved state, the latest one is the head) and a row in SQLite. A session of the workspace starts
    with the repository restored from the latest bundle, and saves a new bundle when it ends (and on the agent tool
    `repo_save`). One person owns a workspace, so there is one writer and no merge. The repository is ephemeral: it
    is kept while the workspace uses it, and an unused one expires after a set time (default 90 days, with a notice
    7 days before).
13. **Promote a repository.** "Publish repository" (a person, or an agent on the person's request) creates the
    repository on GitHub or Azure DevOps where the person has the right, and pushes the full history from the
    bundle. Then the Orchestra copy becomes read only with a link to the new remote, and the project that gets the
    chat (decision 3) binds the new remote. The promotion is an audit row and a `change` context entry, so the
    project can trace its code back to the workspace chats.
14. **The transfer path is to confirm first.** A sandbox must get and send a bundle without a long-lived secret.
    Check in phase G which path Sand supports: an Orchestra agent tool that streams the bundle, a short-lived
    write URL for one blob, or Sand's file export (ADR 0013 item S6). Choose the one that needs no change to the
    sandbox network policy if there is one.

## Phases

| Phase | Scope |
|---|---|
| A | The workspace project: `projects.kind`, create at first sign-in, the sidebar entry, "New chat" default. |
| B | Chat visibility: the column, "Share with project", read-only shared chats for members, the sidebar section "Shared in <project>". |
| C | Move a chat and "New project from this chat", with `context_moves` and the provenance line. |
| D | Context entries: kinds, sources, visibility, the `change` entry on done, the lead prompt line. |
| E | Ask the project: the Ask mode, `context_search` (FTS5 or `LIKE`), "Save to project", saved answers first. |
| F | Connections and evidence: project connections, `session_context`, `session_tool_calls`, the transcript archive, evidence spans and `transcript_read`. |
| G | Workspace repositories: the Orchestra-hosted repository, restore and save in a session, expiry, "Publish repository" to GitHub or Azure DevOps. |

Each phase is one pull request with a store migration (SQLite only), unit tests, a test on the sqliteless job, a
CHANGELOG line and an upgrade note. No phase drops a table or a column.
