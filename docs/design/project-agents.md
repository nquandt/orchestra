# Project agents: a team agent and its personas in a project

**Status:** Draft, 2026-12-17. Nothing in it is built.

This design is the first step to [Orchestra 6 §3.3 and §6.3](orchestra-6.md#33-running-agent-work-agent-plane-not-sand)
that a person can use in Orchestra 5.x. It keeps today's lead threads and delegation. It adds one thing: the
lead and its workers get the tools, instructions and MCP servers of a team agent's persona.

## 1. The problem

A project today configures the lead's model, thinking level and instructions, and its repositories
(`PUT /v1/projects/{id}/lead/settings`). A lead or worker session has no MCP servers other than Orchestra's own
tools and what the person's Sand profile adds. The person cannot say "this project uses the supply chain team
agent", and a worker does not get the lead's instructions.

Agent Plane already has what is missing ([registry schema](https://github.com/nquandt/agentplane/blob/main/src/registry/schema.ts)):
an agent has a `team`, MCP servers (Switchboard gateways with tool patterns) and personas with `instructions`.
`GET /v1/agents/{id}` gives these to a person who may invoke the agent. Sand already takes `instructions` and `mcp`
in `POST /v1/sessions`. Only the link from an Orchestra project to an agent persona is missing.

## 2. Concepts

- **Agent:** a coworker on a team, defined in the agent registry and served by Agent Plane. One agent works on
  many projects. A team can have more than one agent, and a project can be the only work of an agent.
- **Persona:** one role of an agent, for example `lead`, `worker` or `reviewer`. It holds the Switchboard profile
  (GitHub, Azure DevOps, Confluence, a knowledge graph: any MCP server behind Switchboard), the instructions and
  the skills.
- **Project agent:** a link from a project to an agent, with the persona for each role in the project.

Orchestra keeps no copy of MCP servers, skills or credentials. They stay in the registry and Switchboard, where an
agent's sponsor changes them by pull request.

## 3. What a project gets

| Role | Persona setting | Used by |
|---|---|---|
| Lead | `leadPersona` | the project's lead threads (`kind: lead`) |
| Worker | `workerPersona` | delegated child sessions (`kind: child`) and dispatched work items (`kind: dispatch`) |

Project settings show a new section, **Agent**:

- a picker of the agents that the person may invoke, grouped by team (from Agent Plane);
- for the chosen agent, one picker per role with its personas, and what each persona brings (its MCP servers and
  a summary of its instructions);
- "None" keeps today's behavior: sessions with the person's own Sand profile only.

The project instructions stay. A session's instructions are, in order: the persona's instructions, then the
project's instructions, then the session prompt.

## 4. Who a session runs as

| Session | Runs as | Why |
|---|---|---|
| A lead thread a person starts | the person (`x-sand-on-behalf-of`), with the agent's MCP servers and the persona's instructions | It is the person's own work in the project. The audit shows the person. |
| A delegated or dispatched worker | the person who approved or started it, with the worker persona | Same as today; the person's approval starts it. |
| An automation (thread kind `run`, later) | the agent identity, through Agent Plane | Nobody presses Start; the work is the team's. ADR 0006. |

With on-behalf-of sessions, Switchboard brokers the person's own credentials (`per-user`, `entra` on-behalf-of):
the agent's MCP servers decide which tools the session sees, and the person's access decides what the tools can
do. The agent's own credentials (`managed-identity`, `github-app`, the persona's Switchboard profile) apply only to
sessions that run as the agent, through Agent Plane. The thread shows the agent, the
persona and the person it runs as.

## 5. Contracts

All changes are additive. Each product checks the other's capability before it uses a new field.

- **Agent Plane:** no change. `GET /v1/agents` lists the agents the caller may invoke, and `GET /v1/agents/{id}`
  gives `team`, `personas[]` with `instructions` (when the caller may invoke) and the agent's `mcp` servers.
  Agent Plane keeps the persona's `switchboardProfile` and the identities out of its API on purpose, so an
  on-behalf-of session cannot borrow the agent's credentials. Orchestra calls with the person's token (delegated),
  so Agent Plane checks the person's invoke right.
- **Orchestra:** table `project_agents (project_id, agent_id, lead_persona, worker_persona, updated_by, updated_at)`;
  routes `GET` / `PUT` / `DELETE /v1/projects/{id}/agent` (owner to change, viewer to read). `PUT` checks with Agent
  Plane that the person may invoke the agent. On session start, Orchestra reads the persona (cached for 5 minutes)
  and sends the agent's `mcp` and the joined `instructions` to Sand. A change to the agent applies to new sessions
  only.
- **Sand:** no change.
- **Switchboard:** no change.

Without Agent Plane (no `agentplane` setting, or `GET /v1/agents` fails), the Agent section shows "Agent Plane is not
connected" and sessions start as today.

## 6. A new team agent

Today `agentplane agent new <id>` writes only the registry file; the Sand identity, the Switchboard profile and the
Entra Agent ID are manual steps ([agent onboarding](https://github.com/nquandt/platform/blob/main/docs/agent-onboarding.md)).
The Agent picker links to an Agent Plane flow that:

1. writes the registry file with the team, the sponsors, a `lead` and a `worker` persona and a Switchboard profile
   from presets (GitHub, Azure DevOps, Atlassian);
2. writes the Sand identity entry and the Switchboard profile as pull requests;
3. prints the Entra Agent ID step for a tenant admin, who must do it.

That flow is an Agent Plane item, not part of this Orchestra change.

## 7. Later

- **Ask the project and other agents.** An `<agent>__ask` tool per team agent in Switchboard, under the
  `a2a.mayCall` / `acceptsFrom` rules that Agent Plane already checks. A person's own agent can then ask two teams'
  agents.
- **Knowledge.** A knowledge graph is one more MCP server in a persona's profile. Orchestra's project memory stays
  for notes about the project.
- **Orchestra 6.** The executor port with the `agentplane` adapter replaces on-behalf-of sessions for automations
  first, then for workers.

## 8. Build order

1. Orchestra: `project_agents`, the routes, the Agent section in project settings, and the persona fields on the
   Sand session start for lead, child and dispatch sessions.
2. Agent Plane: the new-agent flow (§6).
3. Switchboard: `<agent>__ask` (§7).
