# Project agents: a team agent works on Orchestra projects

**Status:** Steps 1 to 3 of §9 are built (Orchestra 5.20.0 and the next release, Agent Plane 0.17.0). Steps 4 to 6
are a draft. The owner agreed on the direction (registry link, project keys, service-to-service calls, the day-to-day
model in §2).

This design is the first step to [Orchestra 6 §3.3, §3.4 and §6.3](orchestra-6.md#33-running-agent-work-agent-plane-not-sand)
that a person can use in Orchestra 5.x.

## 1. The problem

A project today configures the lead's model, thinking level and instructions, and its repositories. A lead or
worker session has no MCP servers other than Orchestra's own tools and what the person's Sand profile adds. A
project cannot say "the supply chain team agent works here", and that agent, when a person talks to it in Agent
Plane or Teams, cannot see the project or start work in it.

Agent Plane already has the agent: a `team`, MCP servers (Switchboard gateways with tool patterns), personas with
`instructions`, identities per environment, and the A2A rules. Sand already takes `instructions` and `mcp` in
`POST /v1/sessions`. The link between an agent and an Orchestra project is missing.

## 2. How people work day to day

An agent is a coworker on a team. People talk to it in Agent Plane today and in Teams later. It works on several
projects, and a project can have one or more agents.

**Rule: the talk lives where people talk; the work lives in Orchestra.**

- Conversations stay in Agent Plane (or Teams), with their visibility. A private chat stays private.
- Work goes to Orchestra: items, runs, pull requests, status, blocking questions, decisions.
- Links go both ways. An item or run made from a conversation records the conversation and the requester; the
  conversation gets the link. Orchestra stores a short "why" note (project memory), never the transcript.

| A person says (Agent Plane or Teams) | What happens | Runs as | Where it shows |
|---|---|---|---|
| "What is the status of Warehouse Management?" | The agent reads Orchestra with its tools. Nothing new. | the agent, read only | the chat |
| "Draft these 3 items from sprint planning" | 3 items in state `proposed`, requester = the person | the agent | Orchestra inbox: the person accepts or changes them |
| "Start on these 3 items" | 3 runs, not steered; draft pull requests; questions go to the inbox | the agent's identity | the project's runs; links in the chat |
| "Let's work on this together" | a thread in Orchestra that the person owns and steers | the person (on behalf of) | the Orchestra thread; a link in the chat |
| "Ask the payments agent about the API" | an A2A call under `mayCall` / `acceptsFrom` | the agent | the chat |

Default: "start work" from a chat runs as the agent, like an automation, because nobody steers it. It runs as the
person only when the person says so ("with me") or when the work needs the person's own access. Each run records
two names: the actor (who did it) and the requester (who asked).

**Centralize or isolate.** Centralize in Orchestra what a teammate needs to continue the work: items, runs,
pull requests, blocking questions, decisions, the agent's summary of a planning talk. Keep apart private chats,
workspace projects, the transcripts of a person's own steered sessions, and exploration that made no work. The
test: if the person went on holiday tomorrow, would a teammate need it?

## 3. The link: the registry names the projects

The agent's maintainers decide where the agent works, by pull request in the registry:

```yaml
orchestra:
  projects:
    - project: warehouse-management   # the Orchestra project key (§4)
      lead: lead                      # persona for lead threads
      worker: worker                  # persona for workers and dispatch
```

The link is active only when both sides agree, as with the A2A rules: the registry names the project, and a
project owner picks the agent in Orchestra. One link controls three things:

1. the agents that the project's Agent section offers;
2. the Orchestra projects that the agent's tools can see (§6);
3. the projects in which the agent can start runs as itself.

`agentplane check` validates the shape and that the personas exist. It cannot check that the project key exists:
the link waits until the project exists, in either order. This also serves a later "project definition repo" that
deploys a project and its agent from files: both name the same key.

## 4. Project keys and unique names

- A shared project gets an immutable `key` (`^[a-z][a-z0-9-]{1,39}$`), unique in the deployment. Orchestra
  proposes it from the name at create; the owner can change it before the create.
- Shared project names are unique in the deployment too (case-insensitive).
- Workspace projects (personal) get no key and keep free names.
- Migration: an existing shared project gets a key from its name; a duplicate gets `-2`, `-3`. A duplicate name
  stays (no rename), but a new or renamed project cannot take a used name.

## 5. Orchestra uses the agent in a project

Project settings get a section **Agent**: the agents whose registry names this project, with their team, the
lead and worker personas, and what each brings (MCP servers, a summary of the instructions). The owner picks one;
"None" keeps today's sessions.

| Session | Persona | Runs as (5.x) |
|---|---|---|
| A lead thread that a person starts | `lead` | the person (`x-sand-on-behalf-of`), with the agent's MCP servers and the persona's instructions |
| A delegated child or a dispatched item that a person starts | `worker` | the person, the same way |
| A run that the agent starts (§2), an automation | `worker` | the agent, through Agent Plane (Orchestra 6 executor) |

A session's instructions are, in order: the persona's instructions, the project's instructions, the prompt.
With on-behalf-of sessions, Switchboard brokers the person's own credentials; the agent's own credentials apply
only to runs as the agent.

## 6. The agent's tools in Orchestra

The agent gets `orchestra__*` tools through Switchboard (Orchestra 6 §3.4): read projects and items, create and
update items, comment, start runs. Orchestra scopes them to the projects in the registry link, with a member role
`agent` (no settings, no members, no deletes). Until §3.4 is built, the tools exist only inside Orchestra's own
sessions (the Sand relay).

## 7. Contracts

All changes are additive. Each product checks the other's capability before it uses a new field.

- **Agent Plane.**
  - Registry: the optional `orchestra.projects` block (§3).
  - `GET /v1/services/orchestra/projects/{key}/agents` for a service caller with `AgentPlane.Invoke` that the
    deployment names as Orchestra: the agents that name this project, with `team`, the lead and worker persona
    `instructions`, and the agent's `mcp` servers. Identities and Switchboard profiles stay out of the answer.
    Feature `orchestra.projects` in `GET /v1/agents`.
- **Orchestra.**
  - Projects: `key`, unique shared names (§4), shown in the project header and settings.
  - Table `project_agents (project_id, agent_id, updated_by, updated_at)`; routes `GET` / `PUT` / `DELETE
    /v1/projects/{id}/agent` (owner to change, viewer to read). `PUT` checks the agent with Agent Plane.
  - Session start: reads the link (cached 5 minutes) and sends `mcp` and the joined `instructions` to Sand.
  - Calls Agent Plane as itself (app-only token, `AgentPlane.Invoke`). Without Agent Plane or the feature, the
    Agent section says "Agent Plane is not connected" and sessions start as today.
  - Items and runs: optional `source` (`{ kind: "agentplane.conversation", id, url }`) and `requestedBy`.
- **Sand, Switchboard:** no change for steps 1 to 3.

Setup per tenant: an admin grants Orchestra's identity the app role `AgentPlane.Invoke` (done on the POC,
2026-12-17).

## 8. A new team agent

Today `agentplane agent new <id>` writes only the registry file; the Sand identity, the Switchboard profile and the
Entra Agent ID are manual. A later Agent Plane flow writes the registry file (team, sponsors, `lead` and `worker`
personas, presets for GitHub, Azure DevOps and Atlassian, the `orchestra.projects` link), the Sand and Switchboard
entries as pull requests, and prints the Entra Agent ID step for a tenant admin.

## 9. Build order

1. Orchestra: project keys and unique shared names. Built (5.20.0).
2. Agent Plane: `orchestra.projects` in the registry and the service route. Built (0.17.0).
3. Orchestra: the Agent section, `project_agents`, and the persona settings on session start. Built (next release).
4. Orchestra and Switchboard: `orchestra__*` for agent callers, scoped by the link (§6).
5. Orchestra: runs as the agent through Agent Plane (Orchestra 6 executor), and `source` / `requestedBy`.
6. Agent Plane: the new-agent flow (§8); Switchboard: `<agent>__ask`.
