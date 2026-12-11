# Orchestra 6: design and build plan

**Status:** proposed, for owner review. This is a plan. Nothing in it is built.
**Date:** 2026-12-05
**Base:** Orchestra 5.0.0 (`main`), Sand 0.19.x, Switchboard 0.10.x, Agent Plane 0.5 (0.6 in work).

Orchestra 6 is a full overhaul of Orchestra. It is a project tool where people and agents work on the same board.
A person writes and orders the work. A person or an agent takes an item. An agent's work runs on the platform (Agent
Plane and Sand), and a person reviews the result.

Contents:

1. [The intent of Orchestra](#1-the-intent-of-orchestra)
2. [The product](#2-the-product)
3. [What Orchestra owns and what it reuses](#3-what-orchestra-owns-and-what-it-reuses)
4. [Architecture](#4-architecture)
5. [Data model](#5-data-model)
6. [API](#6-api)
7. [UI](#7-ui)
8. [Auth](#8-auth)
9. [Deploy, scale to zero and wake pings](#9-deploy-scale-to-zero-and-wake-pings)
10. [Migration from 5.0.0](#10-migration-from-500)
11. [Build plan](#11-build-plan)
12. [Open decisions](#12-open-decisions)
13. [Sources](#13-sources)
14. [Appendix: draft platform ADR 0009](#appendix-draft-platform-adr-0009-orchestra-6-boundaries)

---

## 1. The intent of Orchestra

### 1.1 The intent in one paragraph

Orchestra lets a person hand real work to agents and stay in charge. The work is written down as items in a
project. Agents do the work in isolated computers, on their own branches, and deliver results a person can check (a
pull request, a report). A person decides at the points that matter: what is ready, what an agent may do, and what is
done. The person sees outcomes, not transcripts. The amount of autonomy is a setting of each project, and it starts
low.

### 1.2 The ideas that stayed in every version

| Idea | Where it is written |
|---|---|
| Leave an agent working and close the laptop. | `orchestra-v1-final:spec/vision.md` ("The laptop can be closed. The agent keeps going.") |
| A person in the loop is a first-class feature: questions and approvals are UI, not a terminal. | `orchestra-v1-final:spec/vision.md` principle 4; `orchestra-v3-final:README.md` ("an agent's question or permission request is a card you answer") |
| Model a team, not a task queue: roles such as product owner, engineer, reviewer. | `orchestra-v1-final:spec/vision.md` principle 1; `orchestra-v1-final:spec/roles.md` |
| A work graph: items with dependencies, done in order, some in parallel. | `orchestra-v1-final:spec/tasks.md`; `orchestra-v3-final:spec/research/governance-direction-2026-11-08.md` (work graph W1 to W6); `orchestra-v4-final:docs/blocks/work.md` |
| Work ends in a pull request, and a person merges. | `orchestra-v1-final:spec/roles.md` (Engineer and Reviewer pair); `orchestra-v3-final:README.md` ("only a person merges to `main`"); `docs/architecture.md` on 5.0.0 ("Agents cannot set work to `done` or `cancelled`") |
| A software factory: work comes in, agents do it inside written rails, people decide at gates. | `orchestra-v3-final:README.md`; `orchestra-v3-final:spec/openspecs/fleet-factory-vision.md`; `orchestra-v4-final:README.md` |
| The person writes the goals and the rules. No agent may change them. | `orchestra-v3-final:spec/research/governance-direction-2026-11-08.md` ("A person writes the goals, rules and boundaries") |
| Autonomy is a lever per project: plain project tool, reviewers only, up to end to end. | same file, "What the owner said" |
| Outputs, not transcripts. | `orchestra-v4-final:docs/invariants.md` OUT-1, OUT-2; `orchestra-v4-final:docs/plan.md` rule 6 |
| Each state has an owner and an end. | `orchestra-v4-final:docs/invariants.md` ST-1; `orchestra-v4-final:docs/lessons.md` ("State with no end") |
| No credential in the agent's computer; the platform holds them. | `orchestra-v1-final:spec/vision.md` principle 2; `orchestra-v4-final:docs/invariants.md` SEC-2, TOOL-1 |
| A UI like Linear or Asana for the work, and like Claude for the talk. | `orchestra-v4-final:docs/ui/direction.md` ("Copilot-style or Claude-style app ... with Linear or Asana style project tools") |

### 1.3 What each version learned or dropped

| Version | What it was | What it learned or dropped, and why |
|---|---|---|
| v1 (`orchestra-v1-final`) | .NET API and processor, Service Bus, SQL, its own agent and harness, the `orca` CLI, a task DAG with roles. | Dropped its own agent: maintained harnesses are better and an unused path rots (`orchestra-v1-final:spec/roadmap.md`, "Why the default moved"; `orchestra-v3-final:spec/openspecs/fleet-replaces-orchestra.md`). Kept: Entra, sandboxes, the task graph idea, the reviewer pair, "Orchestra is three separable products" (agent, work graph, tool). |
| v2 / v3 "fleet" (`orchestra-v3-final`) | Bun and SQLite. Real harnesses in sandboxes, a router, profiles, projects with lifecycles, knowledge, a merge queue, breakers, a steward, cost records. | It worked (169 merges at about $0.21 each) but grew too big: 157 tables, 283 routes, 124 settings; 69% of sessions were checkers, not builders; weak item text caused most rework; dead sessions kept claims; breakers stopped whole projects; SQLite on a file share broke deploys; "the system builds the system" blocked its own fixes (`orchestra-v4-final:docs/lessons.md`, `orchestra-v4-final:docs/adr/0001-rewrite-v4.md`). The owner picked pi as the one harness (`orchestra-v3-final:spec/research/owner-decisions-2026-11-08.md`). |
| v4 (`orchestra-v4-final`) | A design-first .NET rewrite: 17 blocks with contracts, invariants, a tool gateway with approvals, leads and channels, flows. | Good rules (invariants, the tool gateway, outputs, the UI direction). Too much design before a working product; it reached "target B" and stopped. Its blocks became products: the tool gateway is now Switchboard, sandbox and runtime are Sand, agent identity is Agent Plane. |
| v5 (5.0.0, `main`) | Bun and TypeScript, split out of the Sand repo. A thin project and work layer over Sand: projects, members, work items, manual dispatch, personal leads with delegation, agent tools through Sand's relay. | Keeps the person in charge: manual start only, proposed items never auto-promote, agents cannot close work. Ported v4's rules for projects and work (`docs/architecture.md`, "The rules"). It runs agents as the person (`Sand.Service` + `x-sand-on-behalf-of`), which the platform now wants to move to Agent Plane (platform ADR 0007). |

### 1.4 What Orchestra 6 keeps from this

1. **Small.** A tool a person would open every day, not a platform of blocks. Build only what a test or a real
   project needs (`orchestra-v4-final:docs/plan.md` rule 4).
2. **The person decides.** Start, review and done stay with people until a project turns more on.
3. **Outputs first.** An item shows its results. A transcript is one click away, in the product that owns it.
4. **Every state has an end** (a time limit and a clean-up), and every handler is safe to run twice.
5. **Orchestra does not build Orchestra.** We build it with Claude Code and Sand, and track it in Azure Boards
   (`orchestra-v4-final:docs/invariants.md` BLD-1; platform ADR 0002).
6. **No runtime of its own.** Execution, agents and tools belong to the other products.

---

## 2. The product

### 2.1 One sentence

Orchestra 6 is where a team plans work, gives each item to a person or an agent, and checks what came back.

### 2.2 The main things a person does

1. Make a project, add people, bind repositories, and choose which agents may work in it.
2. Write items on a board. Order them. Link the ones that wait for others.
3. Assign an item to a person, or to an agent with a persona (for example "supply" as "engineer").
4. Start the agent's run. Orchestra hands the item to the agent through Agent Plane; the agent works in Sand.
5. Watch the run's state on the item. Answer what the agent asks, in the Inbox.
6. Review the result: open the pull request, accept the item, or return it with a note. A return starts a new run
   with the note.
7. Mark the item done. Only a person can.

### 2.3 Concepts

| Concept | Meaning |
|---|---|
| Project | The boundary of the work: members, repositories, agents that may work in it, the board, settings. |
| Member | A person with a role in a project: `owner`, `member` or `viewer` (as in 5.0.0). |
| Item | One unit of work: a key (`ORC-12`), title, description, acceptance, type, state, priority, labels, assignee, dependencies. |
| Assignee | A person, or an agent with a persona. One at a time. |
| Project agent | An agent from Agent Plane that the project allows, with the personas it may use here (a "project assignment", platform `docs/factory-identity.md` §2). |
| Run | One attempt of an agent on an item. It has a state, a start and an end, and links to the Agent Plane conversation and the Sand session. Earlier versions called this a job or a dispatch. |
| Output | The typed result of a run: `pull_request`, `report`, `question`, or `failure`, with a short summary. |
| Review | A person's verdict on an item in review: `accept` or `return`, with a note. |
| Inbox card | Something a person must do: review an item, answer a held run, a time-out, an agent's question. |

### 2.4 Item states

The states of 5.0.0 stay, with the 5.0.0 labels in the UI.

| State | UI label | Who moves it on | End of the state |
|---|---|---|---|
| `proposed` | Proposed | a member promotes or cancels | none; an agent may only create proposed items |
| `ready` | Ready | a member assigns and starts, or cancels | a card after 24 h with no start |
| `in_work` | In progress | the run (agent) or the person who works on it | a run has a time limit; a person item has none |
| `in_review` | In review | a member accepts (to `done`) or returns (to `ready`) | a card after 24 h with no review |
| `done` | Done | final; only a person | none |
| `cancelled` | Cancelled | final | none |

The third return parks the item for a person (`return_limit`, as in 5.0.0). Dependencies are open until the other
item is `done`.

### 2.5 Not in Orchestra 6 (for now)

Automatic pickup of ready work, flows and factory templates, gates other than a person's review, a scorecard,
releases, merge queues, project memory, a code graph, Teams. Each can come later on this base (§11.10).

---

## 3. What Orchestra owns and what it reuses

### 3.1 Summary

| Need | Owner | Orchestra's part |
|---|---|---|
| Projects, members, items, board, assignment, runs (as work records), review, Inbox | **Orchestra** | owns |
| Agent identities, personas, who may invoke an agent, conversations with agents | **Agent Plane** | reads agents; invokes runs; links conversations |
| Sandboxes, sessions, harness, inference, transcripts, session approvals | **Sand** | none for agent work (through Agent Plane); a link for a person's own session |
| Tools for agents (GitHub, Azure DevOps), tool rules, tool audit | **Switchboard** | is an upstream: agents call `orchestra__*` tools |
| Code and pull requests | **GitHub** (or Azure Repos) | reads the pull request state; never merges |
| The team's own tracker | **Azure Boards** (for the platform's own work, ADR 0002) | optional link and import, later |

### 3.2 The overlap with Agent Plane (read this first)

Agent Plane 0.5 has chats with an agent and team threads. Agent Plane 0.6 (in work) makes an agent reply in a
thread only when it is tagged, with the whole thread as context. Orchestra 5.0.0 has **leads**: a person's own lead
agent per project, with threads, delegation to child sessions, and approval of a delegation. These are the same
thing twice: a conversation with an agent about a project.

Platform ADR 0007 (proposed) says Agent Plane owns agents and conversations, and Orchestra calls Agent Plane.
ADR 0006 (proposed) says shared work uses the agent's identity, and a person's own session is private work.

| Option | What it means | Cost |
|---|---|---|
| **A. Orchestra has no agent chat (recommended).** | The talk with an agent lives in Agent Plane. Orchestra's item page links to the run's conversation (and later shows it read-only). A team that wants a "project lead" makes an agent in the registry and assigns it to the project; people tag it in an Agent Plane thread. Orchestra removes leads, delegations and their tables. | Small. Removes about 1,500 lines (`lead.ts`, `capabilities.ts` for leads, lead routes and UI). A person leaves Orchestra to chat. |
| B. Orchestra keeps its own lead chat | v5 stays: a personal lead in each project, on the person's inference. | Two chat products. Leads run as the person, against ADR 0006 for shared work. AB#14 (shared leads with a bot owner) would be built twice. |
| C. Orchestra embeds Agent Plane's chat | The item page shows an Agent Plane thread with a composer. | Needs an embed contract from Agent Plane. A good later step of option A. |

**Recommendation: A now, C later if people ask for it.** The item's comments stay in Orchestra (people's notes on
the work). The talk with the agent stays in Agent Plane. Orchestra never stores message text of an agent
conversation.

### 3.3 Running agent work: Agent Plane, not Sand

| Option | What it means |
|---|---|
| **A. Through Agent Plane (recommended, target).** | Orchestra asks Agent Plane to invoke `agent` with `persona`, an input (the item brief), the actor (the person who pressed Start) and a correlation ID (the run ID). Agent Plane checks the actor may invoke the agent, makes the agent-owned Sand session and keeps the conversation. This is the contract of platform `docs/agent-plane.md` §10. |
| B. Directly on Sand as the person (5.0.0 dispatch) | `Sand.Service` + `x-sand-on-behalf-of`. The run uses the person's model login and Git access. Works today. It is private work in the person's name, and it bypasses agent identities and personas. |
| C. Directly on Sand as an agent | `Sand.AgentHost`. Platform ADR 0007 makes Agent Plane the only client with this role. Not allowed. |

**Recommendation:** build one **executor port** with two adapters. `agentplane` is the target. `sand-person` is
today's dispatch, moved behind the port, so the product works before Agent Plane has an invoke API. A project
setting picks the adapter. `sand-person` goes away when `agentplane` is proven (§11).

What Agent Plane must add for option A (a request to the Agent Plane repo, not built here):

- an app role for a service caller (proposed name `AgentPlane.Invoke`) that Orchestra's identity `orchestra-id`
  holds, with a header that names the actor (proposed `x-agentplane-actor: <object ID>`); Agent Plane checks that
  actor against the agent's invoke list;
- create a conversation for a run with a `correlationId` and a client request ID (today `POST /v1/chats` has
  `clientRequestId`, `agentId`, `persona`, `content`);
- read its state and last messages (today `GET /v1/conversations/{id}/messages?after&wait`), and interrupt it
  (`POST .../interrupt`);
- later, a callback or event feed for the end of a turn, so Orchestra need not poll.

### 3.4 Tools for agents: Switchboard

Today an agent calls Orchestra tools through Sand's relay (`POST /sand-relay/mcp`, capabilities found by
`orchestra.*` labels). Agent Plane's sessions get their tools from Switchboard profiles, and Switchboard's design
already plans Orchestra as an upstream (`orchestra__*` tools, switchboard `docs/design.md`, "Orchestra (later)").

**Recommendation:** Orchestra serves MCP to **Switchboard** as an upstream. Switchboard's rules decide which agent
sees which `orchestra__*` tool. Orchestra checks again on each call: the caller facts (owner `agent:<id>`, actor,
session, labels; switchboard AB#10) must match a live run of that agent on that item. The Sand relay endpoint and
`agent_capabilities` are removed when this works. Alternative: keep the Sand relay (works today, but Agent Plane
controls the session's MCP list, and the relay knows only a person).

The tool set stays small:

| Tool | What | Write |
|---|---|---|
| `orchestra__item_get` | the item of the run, its acceptance, comments, linked items | no |
| `orchestra__item_comment` | a comment on the item of the run | yes |
| `orchestra__item_propose` | a new item in `proposed`, linked to the run's item | yes |
| `orchestra__run_report` | the run's output: kind, summary, pull request URL; moves the item to `in_review` | yes |
| `orchestra__run_ask` | a question for a person; makes an Inbox card; the answer comes back as a message | yes |

Every write takes a `clientId` and keeps a receipt (as `agent_tool_receipts` in 5.0.0).

### 3.5 Approvals and "permission cards"

Today Sand owns approvals inside a session (`approvalMode`, `POST /v1/sessions/{id}/requests/{rid}`).
Switchboard plans approval of destructive tools (SG-11). Agent Plane has none yet. Orchestra 5.0.0 owns needs-you
cards and the approval of a lead's delegation.

**Recommendation: Orchestra shows, the owner decides.** Orchestra's Inbox lists Orchestra's own cards (review,
time-out, held run, an agent's `run_ask` question). When Agent Plane exposes the open requests of a run, the Inbox
shows them too, and the buttons call Agent Plane, which records the approver. Orchestra never answers a Sand
request of an agent-owned session itself. Alternative: Orchestra becomes the approval service for the platform. Not
recommended: a fourth copy of the same state.

### 3.6 Azure Boards and GitHub

The platform's own work lives in Azure Boards (platform ADR 0002); that does not change. The question is what
Orchestra does with an outside tracker.

| Option | What it means |
|---|---|
| **A. Orchestra items are the truth; link and import later (recommended).** | Orchestra works alone. A later slice adds a link from an item to `AB#<id>` or a GitHub issue, and an import of a Boards query into `proposed` items. Write-back (state, a comment) goes through Switchboard `ado__*` tools as the person. |
| B. Azure Boards is the truth | Orchestra is a view plus an agent runner over Boards. Every item change is a call to Azure DevOps. Orchestra cannot work without it. |
| C. Two-way sync | Both are true. Conflicts, field mapping and loops. v3 planned this and never finished it (`orchestra-v3-final:spec/openspecs/fleet-factory-vision.md`, "Ingestion pipeline"). |

GitHub: an output carries the pull request URL. Orchestra shows its state (open, merged, closed, checks). First
it reads the state through Switchboard's person API from the browser (`POST /api/me/tools/call`, the person's own
GitHub access), so Orchestra holds no GitHub credential. A GitHub webhook comes later, with the pull request review
agent (platform `docs/ideas/pr-review-agent.md`). Orchestra never merges.

---

## 4. Architecture

### 4.1 Shape

```text
 Browser (orchestra-web)                         Agent in a Sand session
   │  Entra token (Orchestra API)                   │  MCP
   │  Agent Plane token (list agents, links)        ▼
   │  Switchboard token (pull request state)     Switchboard ──── orchestra__* ───┐
   ▼                                                                             │
 orchestra-control  (Bun, one replica, scale to zero)  ◄──────────────────────────┘
   ├─ API /v1, /v2 ─ store (SQLite + Litestream, or Postgres)
   ├─ MCP for Switchboard (/mcp)
   ├─ executor port ─┬─ agentplane adapter ──► Agent Plane ──► Sand (agent-owned session)
   │                 └─ sand-person adapter ─► Sand (5.0.0 dispatch; removed later)
   ├─ reconcile on wake (runs, time-outs)
   └─ wake pings ──► Agent Plane, Switchboard, Sand (GET /healthz)
```

### 4.2 Rules

- One service, `orchestra-control`, with the web app built into it (as 5.0.0).
- Orchestra calls other products only through their public HTTP APIs, with Entra tokens. No shared database, no
  shared code at run time (platform ADR 0008).
- The executor port is the only place that knows Agent Plane or Sand session APIs.
- Every state change writes its transition and audit row in the same transaction (as 5.0.0).
- No timer is the only way a state ends. The service may be asleep, so every time-out is also checked on wake and on
  read (§9.3).
- Keep the stack of 5.0.0: Bun, TypeScript, zod contract package, React and Vite and Tailwind, `@orchestra/entra`,
  `@orchestra/handoff`, `@orchestra/ui-session`.

### 4.3 Packages after the overhaul

| Path | Keep or change |
|---|---|
| `services/orchestra-control` | keep; remove leads, capabilities, code graph, Sand relay; add items v2, agents, runs, executor port, MCP for Switchboard, wake |
| `apps/orchestra-web` | rework: board, item panel, runs, Inbox, agents |
| `packages/orchestra-contract` | keep; new schemas for v2 |
| `packages/entra`, `packages/handoff`, `packages/repo-key` | keep |
| `packages/ui-session` | keep the frame, theme and states; drop session chat parts Orchestra no longer uses |
| `packages/client-core` | trim to sign-in and the few Sand, Agent Plane and Switchboard calls the web app makes |
| `scripts/code-graph-indexer.ts`, `test/code-graph-indexer.test.ts` | remove |
| `scripts/deploy-orchestra.ts` | keep; add the Agent Plane and Switchboard settings |

---

## 5. Data model

The store stays the 5.0.0 store: one append-only list of `CREATE ... IF NOT EXISTS` statements, SQLite by default,
Postgres as an option. Orchestra 6 adds one rule: a table can be dropped by a numbered step that first exports its
rows (§10.3).

### 5.1 Kept from 5.0.0

`users`, `projects`, `project_members`, `project_settings`, `project_repos`, `audit`, `work_items`, `work_deps`,
`work_transitions`, `work_timeouts`, `work_comments`, `agent_tool_receipts`.

### 5.2 Changed

| Table | Change |
|---|---|
| `projects` | add `key` (2 to 6 capitals, unique per tenant, for item keys) and `next_item_number` |
| `work_items` | add `number` (key = project key + number), `type` (`task`, `bug`, `research`, `docs`), `labels` (JSON), `acceptance` (text), `assignee_kind` (`person`, `agent`, none), `assignee_id`, `persona`, `parent_id` |
| `work_comments` | add `author_kind` (`person`, `agent`) and `run_id` |

### 5.3 New

| Table | Columns (short) | Notes |
|---|---|---|
| `project_agents` | project, agent_id, personas (JSON), added_by, added_at | which agents may work in the project; owner only |
| `runs` | id, project, item, attempt, executor (`agentplane`, `sand-person`), agent_id, persona, actor (person who started), state, external_conversation_id, external_session_id, started_at, ended_at, deadline, end_reason, version | one attempt; at most one live run per item |
| `run_transitions` | run, from, to, cause, at, by | append-only |
| `run_outputs` | run, kind (`pull_request`, `report`, `question`, `failure`), summary, url, data (JSON), at | typed result; no transcript |
| `reviews` | item, run, reviewer, verdict (`accept`, `return`), note, at | |
| `inbox_cards` | id, project, item, run, kind, state (`open`, `done`), opened_at, closed_at, closed_by | one card per cause; closes when the cause clears |
| `external_links` | item, system (`azure-boards`, `github-issue`, `github-pr`), ref, url | later slice |
| `wake_state` | product, last_ping_at, last_ok_at | for the wake pings |

### 5.4 Run states

| State | Meaning | Next | End |
|---|---|---|---|
| `requested` | Orchestra asked the executor | `running`, `failed` | start limit (2 min) |
| `running` | the agent works | `waiting`, `reported`, `failed`, `cancelled` | run limit (project setting, default 2 h) |
| `waiting` | the agent asked a person (a card is open) | `running`, `cancelled` | the card's time-out (24 h), then `failed` |
| `reported` | the agent sent `run_report`; item in `in_review` | final | none |
| `failed` | time-out, harness error, lost sandbox, refused | final; a retry is a new run | none |
| `cancelled` | a person stopped it | final | none |

A run that ends without a report (the conversation's turn ended, no `run_report`) becomes `failed` with
`no_report`, and the item goes back to `ready` with a card. This is the "typed output or typed failure" rule
(`orchestra-v4-final:docs/invariants.md` OUT-1).

---

## 6. API

All routes take and give JSON checked by `@orchestra/orchestra-contract`. Errors are
`{ "error": { "code", "message" } }`. 404 for a project the caller cannot see, 403 for a role too small (5.0.0
rules). `GET /v1/version` gives `api: 2` from 6.0.0.

### 6.1 Kept as is

`GET /healthz`, `GET /ready`, `GET /v1/config`, `GET /v1/version`, `GET /v1/me`, the project routes, the member
routes and the repository routes of 5.0.0.

### 6.2 Items (v2)

| Route | Who | What |
|---|---|---|
| `GET /v2/projects/{p}/items?state&assignee&label&q` | viewer | list, board order |
| `POST /v2/projects/{p}/items` | member | create (`clientItemId` makes it idempotent) |
| `GET` / `PATCH /v2/items/{key}` | viewer / member | read; change text, type, labels, priority, acceptance (`expectedVersion`) |
| `POST /v2/items/{key}/move` | member | `{to, expectedVersion, note?}`: promote, start by hand, cancel, done |
| `PUT /v2/items/{key}/assignee` | member | `{kind: person|agent|none, id, persona?}`; an agent must be a project agent and the caller must be allowed to invoke it |
| `POST` / `DELETE /v2/items/{key}/dependencies` | member | as 5.0.0 |
| `GET` / `POST /v2/items/{key}/comments` | viewer / member | people's comments; agent comments come through MCP |
| `POST /v2/items/{key}/review` | member | `{verdict: accept|return, note}` |

### 6.3 Agents and runs

| Route | Who | What |
|---|---|---|
| `GET` / `PUT` / `DELETE /v2/projects/{p}/agents[/{agentId}]` | viewer / owner | project agents and their personas |
| `POST /v2/items/{key}/runs` | member | start a run of the assigned agent (`clientRunId`); the caller is the actor |
| `GET /v2/items/{key}/runs`, `GET /v2/runs/{id}` | viewer | runs, states, outputs, links to the conversation and the session |
| `POST /v2/runs/{id}/cancel` | member | interrupt and cancel |
| `POST /v2/runs/{id}/message` | member | a note to the running agent (Agent Plane message) |
| `GET /v2/projects/{p}/runs?state=live` | viewer | the live runs of a project |

### 6.4 Inbox

| Route | Who | What |
|---|---|---|
| `GET /v2/inbox` | signed in | open cards in the caller's projects, newest first |
| `POST /v2/inbox/{card}/answer` | member | answer a `question` card (sent to the agent) |

### 6.5 For other products

| Route | Caller | What |
|---|---|---|
| `POST /mcp` | Switchboard (app role `Orchestra.Tools`, caller facts in `x-switchboard-*`) | the `orchestra__*` tools (§3.4) |
| `POST /v2/hooks/agentplane` | Agent Plane (app role `Orchestra.Callback`), later | the end of a run's turn; wakes Orchestra |

### 6.6 Removed

`/v1/projects/{id}/work*` (moved to v2 in 6.0.0), `/v1/projects/{id}/sessions/*`, `/v1/projects/{id}/dispatches`,
`.../dispatch*` (replaced by runs in 6.2.0), all `/v1/projects/{id}/lead*` and `/v1/lead/*`, `/v1/projects/{id}/graph/*`,
`/v1/needs-you` (replaced by `/v2/inbox`), `POST /sand-relay/mcp` (6.4.0).

---

## 7. UI

Direction: the v4 drafts that the owner accepted (`orchestra-v4-final:docs/ui/direction.md`): a left sidebar, a
board or list with a detail panel on the right, calm greys and one accent, light and dark, a command palette, and a
layout that works on a phone. Keep the 5.0.0 app frame (`@orchestra/ui-session`).

| Page | What is on it |
|---|---|
| Sidebar | Inbox (count), My items, Projects (each with a dot and a count), Agents; account and theme at the foot |
| Inbox | cards across projects; act in place (review, answer, retry, dismiss) |
| My items | items assigned to me, and items I started runs for |
| Project: Board | columns by state; drag to move (only moves the caller may make); filter by assignee, label, type; keys `j k Enter Esc /` |
| Project: List | the same items as rows, sortable |
| Item panel | title, description, acceptance; assignee picker (people and project agents with a persona); Start run; runs with state, output, pull request and its checks; "Open conversation" (Agent Plane) and "Open session" (Sand); comments; review buttons; history |
| Project: Runs | live and recent runs of the project |
| Project: Settings | members, repositories, project agents and personas, executor, run limit, return limit |
| Agents | the agents the person may invoke (from Agent Plane), and the projects they are in |

Removed: the session list as Home, the Lead and Leads tabs, the Sessions and Sandboxes pages (Sand web has them), the
Knowledge and Code placeholders.

---

## 8. Auth

The same model as the other products.

| Who | How |
|---|---|
| A person in the browser | Entra, the existing `Orchestra` app registration, scope `user_impersonation`. Admission: `ORCHESTRA_ALLOWED_USERS` now; an Entra group later (the same as Agent Plane's invoke groups). Project roles as 5.0.0. |
| The browser to Agent Plane | the person's token for `AgentPlane.Use` (list agents, open a conversation) |
| The browser to Switchboard | the person's token for `Switchboard.Use` (pull request state through the person API) |
| The browser to Sand | the person's `sand.use` token, only for a link to a person's own session |
| Orchestra to Agent Plane | managed identity `orchestra-id`, app role `AgentPlane.Invoke` (to add), actor header |
| Orchestra to Sand (until 6.3) | `orchestra-id`, `Sand.Service` + `x-sand-on-behalf-of`, and the person's service grant (5.0.0) |
| Switchboard to Orchestra | Switchboard's identity, app role `Orchestra.Tools` on the Orchestra app registration; Orchestra trusts the caller facts only from that caller |
| Agent Plane to Orchestra (later) | Agent Plane's identity, app role `Orchestra.Callback` |

Rules that stay: no token or secret in a session, prompt, log or audit row; secret-looking names refused; agents
cannot move an item to `done` or `cancelled`; an agent can only act on the item of its own live run.

---

## 9. Deploy, scale to zero and wake pings

### 9.1 Deploy

No change to the 5.0.0 path (platform ADR 0008): `rg-orchestra`, container app `orchestra-control`, its own
registry, identity `orchestra-id`, a tag `v<version>` runs `release.yml`, a person can run
`scripts/deploy-orchestra.ts`. The profile gets `agentplane` and `switchboard` objects (URL and scope). Max one
replica; SQLite with Litestream by default.

### 9.2 Wake pings

Orchestra 5.0.0 has none. Orchestra 6 copies Agent Plane's rule (agentplane `src/wake.ts`):

- At process start, and on a person's request after 240 s with no ping, send `GET /healthz` to each product
  Orchestra calls: Agent Plane, Switchboard, and Sand while the `sand-person` executor or Sand links are on.
- Every 240 s while a person request is at most 600 s old, or while a run is `requested` or `running` (at most
  30 min after the last run activity).
- Each ping times out at 60 s, is not signed, and is never an error for the caller. `ORCHESTRA_WAKE=off` turns it
  off.

### 9.3 Work while asleep

Container Apps scales on inbound HTTP. Orchestra's own timers and outbound polls do not keep it awake, so in 5.0.0
the dispatch and lead event handling stop when it sleeps. Orchestra 6 does not depend on being awake:

1. **The agent reports in.** `orchestra__run_report` and `orchestra__run_ask` are inbound calls through Switchboard.
   They wake Orchestra.
2. **Reconcile on wake.** At start, Orchestra reads the state of every run that is `requested`, `running` or
   `waiting` from the executor, and applies the time-outs that passed while it slept.
3. **Reconcile on read.** Opening an item, a board or the Inbox checks the runs and time-outs it shows.
4. **Callback, later.** When Agent Plane can call back at the end of a turn, that call wakes Orchestra too.

So a result can wait until the next inbound call, but it is never lost.

---

## 10. Migration from 5.0.0

### 10.1 Kept

The repository layout, the stack, the store and handoff, Entra sign-in, the deploy script and release workflow,
`/v1/version`, projects, members, repositories and their rules, work items with dependencies, transitions, comments,
timeouts and audit, the needs-you causes (as Inbox cards), and `agent_tool_receipts`.

### 10.2 Removed

| Part | When | Why |
|---|---|---|
| Code graph (routes, indexer, tests) | 5.1.0 | not deployed (no storage), no UI, no agent tool |
| `agent_intents`, `lead_intents`, `lead_item_receipts` | 5.1.0 | unused since the intent channel was removed |
| Knowledge and Code tabs | 5.1.0 | placeholders |
| Leads, delegations, lead UI and tables | 6.0.0 | the agent chat lives in Agent Plane (§3.2) |
| Session list Home, Sessions and Sandboxes pages, session-link routes | 6.0.0 | Sand web shows sessions; items show runs |
| Dispatch tables and routes | 6.2.0 | moved into runs and the `sand-person` executor |
| Sand relay MCP and `agent_capabilities` | 6.4.0 | replaced by the Switchboard upstream |
| `sand-person` executor | 6.5.0 or later | when the `agentplane` executor is proven |

### 10.3 Data

- The POC data is small (test projects). Still, nothing is dropped without an export.
- A drop step writes the table's rows as JSON lines to the storage account (container `archive`, one blob per table
  and version), checks the count, then drops the table. The step runs once (a row in a `migrations` table).
- Work items get a `number` in creation order per project. Each project gets a `key` from its name (the owner can
  change it in 6.0.0 before the first item key is shown).
- Items linked to a lead thread keep their state and history; the link is dropped.
- A live 5.0.0 dispatch at upgrade becomes a `sand-person` run with the same Sand session.

### 10.4 Consumers

- **Sand CLI** (`sand project ...`) calls `/v1/projects`, `/v1/projects/{id}/repos` and the session-link routes. The
  project and repository routes stay. The session-link routes go in 6.0.0, so Sand gets a pull request that changes
  `sand new --project` to start a run, or drops it (platform `docs/releases.md` rule for a breaking change).
- **Sand** stops listing Orchestra as a service caller when `sand-person` is removed; the operator removes
  `Sand.Service` from `orchestra-id` and the `Orchestra.SandRelay` role from Sand's identity.
- **Platform docs** (in the platform repository, not changed by this plan): `README.md` ownership row,
  `docs/releases.md` matrix, `docs/contracts.md`, `docs/testing.md` Orchestra checks, and a platform ADR for the
  boundaries in §3 (next number 0009).

---

## 11. Build plan

Each slice is small, ships alone with a tag, and keeps the POC working. Each has its tests and a done check on the
POC. "Unit" means `bun test` on SQLite (and Postgres with `ORCHESTRA_TEST_POSTGRES`); "fake" means a small test
server for the other product, in `test/fakes/`; "boot" means the image starts the same way as in production
(`orchestra-v4-final:docs/invariants.md` BLD-3). CI runs typecheck, `bun test` and the web build on every pull
request, as today.

### 11.1 5.1.0: clear the ground

- Remove the code graph, the unused intent tables (with the export step of §10.3, which this slice builds), the
  Knowledge and Code tabs.
- Add wake pings to Sand (the one product 5.0.0 calls), with `wake_state`.
- Add reconcile on wake for dispatches and time-outs.
- Fix `docs/architecture.md` (stale paths and sections).
- **Tests:** unit for the export-then-drop step (count check, runs once); unit for the wake schedule (fake clock);
  boot test of the image.
- **Done:** POC on 5.1.0; `/v1/version` says 5.1.0; projects and work still work; the log shows a Sand ping at start;
  the archive blob holds the three tables.

### 11.2 6.0.0: the board (API 2)

- Project keys and item keys, type, labels, acceptance, person assignee, people's comments, `/v2` item routes.
- New web: sidebar, board, list, item panel, My items, Inbox with today's card kinds.
- Remove leads and delegations (with export), the session pages and the session-link routes.
- Sand pull request for `sand project` / `sand new --project` (open before the release).
- **Tests:** unit for keys (unique, stable after rename), moves and roles, assignee rules; contract tests for every
  `/v2` route; web tests for the board moves a viewer cannot make; boot test.
- **Done:** two people on the POC make items, assign them to each other, move them across the board on desktop and
  phone, and see each other's changes; the release notes name the Sand CLI break and its pull request.

### 11.3 6.1.0: agents in projects

- Read agents from Agent Plane with the person's token; owner adds project agents and personas.
- Assign an item to an agent with a persona.
- Wake pings to Agent Plane.
- **Tests:** fake Agent Plane: list, unknown agent, a person not in the invoke list cannot assign; unit for
  `project_agents`.
- **Done:** on the POC an owner adds an Agent Plane agent to a project, and a member assigns an item to it; a person
  outside the agent's invoke group does not see it in the picker and gets 403 from the API.

### 11.4 6.2.0: runs (Sand executor)

- Runs, run states, outputs, the executor port, the `sand-person` adapter (5.0.0 dispatch moved behind the port, its
  tables migrated into `runs`).
- Item panel shows runs; Project Runs page; cancel; message.
- Time-outs and "no report" failure.
- **Tests:** unit for every run transition and its end; fake Sand for create, prompt done, failure codes,
  `cursor_expired`, lost sandbox; idempotent start (same `clientRunId`); reconcile after a simulated sleep.
- **Done:** on the POC an item assigned to the person runs on Sand, ends, and its item is in review with the
  session linked; a cancelled run releases the item.

### 11.5 6.3.0: runs through Agent Plane

- Depends on Agent Plane's invoke role and correlation ID (§3.3). If it is not there, this slice waits and 6.4.0 goes
  first.
- The `agentplane` adapter: start, read state, interrupt, reconcile.
- "Open conversation" link on the run.
- **Tests:** fake Agent Plane for invoke, refused actor, turn end, interrupt, duplicate start.
- **Done:** on the POC an item assigned to an agent with a persona runs in an agent-owned Sand session (owner
  `agent:<id>`), the person who pressed Start is the actor in Agent Plane, and Orchestra made no Sand call for it.

### 11.6 6.4.0: agent tools through Switchboard

- `POST /mcp` for Switchboard with the five `orchestra__*` tools, app role `Orchestra.Tools`, caller-fact checks.
- Switchboard config: Orchestra as an upstream, a rule for agents (done by the owner with the admin API; not in this
  repo).
- Remove `POST /sand-relay/mcp` and `agent_capabilities`.
- **Tests:** unit for each tool (run must be live and match agent and item; write receipts; secret check); a call
  with facts of another session is refused; fake Switchboard caller token.
- **Done:** on the POC an agent run comments on its item and reports a pull request through Switchboard; the item
  goes to review; a second agent cannot touch that item.

### 11.7 6.5.0: review and pull requests

- Pull request state on the item (through Switchboard, the person's access).
- Accept and return; a return starts the next run with the note; return limit and parking.
- Remove the `sand-person` executor if 6.3.0 is proven (owner decision 3).
- **Tests:** unit for review rules (only a person; return limit); fake Switchboard for pull request state.
- **Done:** on the POC an item goes ready → run → review → returned → run → review → done, with two pull request
  states shown and the note in the second brief.

### 11.8 6.6.0: Inbox

- All card kinds in one list: review, time-outs, held and failed runs, agent questions, and (when Agent Plane gives
  them) approval requests of a run, answered through Agent Plane.
- Browser notifications (opt in).
- **Tests:** unit for open and close of each card kind (a card closes when its cause clears); fake Agent Plane for
  approvals.
- **Done:** on the POC an agent's question shows in the Inbox, the answer reaches the agent, and the card closes.

### 11.9 6.7.0: Azure Boards link (only if the owner wants it, decision 2)

- Link an item to `AB#<id>`; import a saved Boards query as `proposed` items; write back state and a comment through
  Switchboard as the person.
- **Tests:** fake Switchboard `ado__*` tools; import is idempotent by work item ID.
- **Done:** on the POC an AB item imports, runs, and its state in Boards follows the Orchestra item.

### 11.10 Later

Automatic pickup with a work-in-progress limit (off by default), project flows (which persona does which step), a
reviewer agent on pull requests, a scorecard (first-pass yield, cost per merged change, waits), releases, Teams
through Agent Plane.

---

## 12. Open decisions

| # | Decision | Recommendation |
|---|---|---|
| 1 | Drop Orchestra's leads and delegation, and leave agent chat to Agent Plane (§3.2, platform AP-4)? | **Yes**, in 6.0.0. Link to Agent Plane; embed later. |
| 2 | Source of truth for items: Orchestra, or Azure Boards (§3.6)? | **Orchestra.** A link and import from Boards in 6.7.0, only if a real project needs it. |
| 3 | Run agents as the person on Sand until Agent Plane can invoke for a service (§3.3)? | **Yes**, as the `sand-person` executor, removed one release after the `agentplane` executor is proven on the POC. |
| 4 | Ask Agent Plane for a service invoke role (`AgentPlane.Invoke`, actor header, correlation ID) and later a turn-end callback? | **Yes.** A work item in area `Platform\AgentPlane`; it blocks 6.3.0. |
| 5 | Agent tools through Switchboard (`orchestra__*`) and remove the Sand relay (§3.4)? | **Yes**, in 6.4.0. Needs switchboard AB#10 (caller facts). |
| 6 | Approvals: Orchestra shows them and forwards the answer; it does not own them (§3.5)? | **Yes.** |
| 7 | Break `/v1` work and session routes in 6.0.0, with a Sand CLI pull request, instead of keeping aliases? | **Yes.** The POC has test data only, and the break rule of `docs/releases.md` covers it. |

---

## 13. Sources

Intent and history (read with `git show <ref>:<path>`; these tags are in the private archive of the old repository,
not in this public repository):

- `orchestra-v1-final:spec/vision.md`, `spec/roadmap.md`, `spec/roles.md`, `spec/tasks.md`
- `orchestra-v3-final:README.md`, `fleet/README.md`, `spec/openspecs/fleet-factory-vision.md`,
  `spec/openspecs/fleet-replaces-orchestra.md`, `spec/research/owner-decisions-2026-11-08.md`,
  `spec/research/governance-direction-2026-11-08.md`
- `orchestra-v4-final:README.md`, `docs/plan.md`, `docs/invariants.md`, `docs/lessons.md`, `docs/building-blocks.md`,
  `docs/domain.md`, `docs/blocks/work.md`, `docs/adr/0001-rewrite-v4.md`, `docs/adr/0007-tool-gateway.md`,
  `docs/adr/0016-project-channels.md`, `docs/ui/direction.md`
- 5.0.0: `README.md`, `CHANGELOG.md`, `docs/architecture.md`

Platform (repository `nquandt/platform`): `README.md`, `roadmap.md`, `docs/adr/0002` to `0008`,
`docs/agent-plane.md`, `docs/factory-identity.md`, `docs/contracts.md`, `docs/releases.md`, `docs/testing.md`,
`docs/ideas/pr-review-agent.md`.

Products: sand `docs/service-callers.md`, `docs/control-plane.md`; switchboard `README.md`, `docs/design.md`;
agentplane `README.md`, `docs/api.md`, `src/wake.ts`.

---

## Appendix: draft platform ADR 0009, Orchestra 6 boundaries

The Orchestra repository has no ADR folder, so the decision belongs in the platform repository. This is the draft
text for a follow-up pull request there.

> **0009. Orchestra 6 boundaries**
>
> **Status:** Proposed.
>
> **Context.** Orchestra 5.0.0 runs agents on Sand as the person, has its own lead chat, and gives agents tools
> through Sand's relay. ADR 0006 and ADR 0007 move agent identity and conversations to Agent Plane and tools to
> Switchboard.
>
> **Decision.** Orchestra owns projects, members, work items, assignment, runs as work records, typed outputs,
> review and the Inbox. It starts agent work only through Agent Plane (an interim adapter runs on Sand as the
> person until Agent Plane can invoke for a service). It has no agent chat of its own. Agents reach Orchestra only
> as `orchestra__*` tools through Switchboard. Orchestra shows approvals and forwards answers to the product that
> owns them. Orchestra items are the source of truth for Orchestra projects; Azure Boards stays the tracker for
> the platform's own work (ADR 0002) and can be linked later.
>
> **Consequences.** Orchestra removes leads, the Sand relay and, later, `Sand.Service`. Agent Plane adds a service
> invoke role with an actor and a correlation ID. Switchboard adds Orchestra as an upstream with caller facts.
> The Sand CLI changes with Orchestra API 2.
