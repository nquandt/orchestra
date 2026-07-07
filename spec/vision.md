# Vision

## The Problem

Running a coding agent today means:
- Keeping your laptop open and unlocked for hours
- Losing context when your terminal dies or you close the lid
- No easy way to hand off a running session to a teammate
- No human-in-the-loop unless you're watching the terminal

Local harnesses are excellent. But they're *local*. Every session is tied to one machine.

---

## The Vision

**Orchestra** makes the coding agent a cloud-native service. (Originally framed around hosting pi; the system as built runs our own `@orchestra/agent` under `@orchestra/harness` — same vision, our own runtime.)

You open a browser, log in with your Entra ID, point it at a repo, describe a task, and hit **Run**. Orchestra:

1. Provisions a hardware-isolated microVM (ACA Sandbox) in seconds
2. Boots `@orchestra/agent` inside it, connected to Azure AI Foundry — no credentials in agent code
3. Streams the agent's output live to your browser
4. Surfaces human-in-the-loop prompts (confirmations, clarifications, approvals) as web UI widgets
5. Snapshots the sandbox at any pause point so you can close the tab and come back later
6. Keeps a full session history — fork, resume, branch — just like local pi, but in the cloud

The laptop can be closed. The agent keeps going.

---

## Inspiration

| Project | What we borrow |
|---------|----------------|
| [jayminwest/warren](https://github.com/jayminwest/warren) | Cloud-hosted agent harness, always-on session model |
| [Squad](https://www.trysquad.ai/) | Web-first agent UI, human-in-the-loop flow, team collaboration |
| Pi's own RPC mode | Original integration primitive (superseded — we built `@orchestra/agent` + harness instead) |
| ACA Sandboxes | Snapshot/resume, deny-default egress, managed identity, swarm patterns |

---

## Design Principles

1. **Model a real team, not a task queue.** Agents have roles (PO, Architect, Engineer, Reviewer) with distinct responsibilities, constraints, and handoff protocols — the same structure that makes human teams effective.
2. **Never store credentials in agent code.** Managed identity everywhere.
3. **Every session is resumable.** Snapshot the sandbox. Persist the session events/transcript.
4. **Human-in-the-loop is a first-class citizen**, not an afterthought. Configurable per task, per project, or globally.
5. **Same system everywhere.** Local dev with docker-compose (`./dev.sh`), cloud with unified Bicep + Container Apps (ADR-12) — one worker runtime for both.
6. **Agent isolation by default.** Deny-default egress. The agent only reaches what you explicitly allow.
7. **Dogfood everything.** Orchestra is the first project managed by Orchestra.
8. **Start small.** MVP is one user, one repo, one task chain. Parallel swarms are a V2 problem.

---

## North-Star Goals (V1)

- [ ] Launch an agent against any Azure DevOps repo from a web page
- [ ] Watch the agent work in real time (streaming output)
- [ ] Pause, resume, and snapshot sessions
- [ ] Respond to human-in-the-loop prompts from the browser
- [ ] All infrastructure managed by Aspire; one-command local start, one-command cloud deploy
- [ ] Zero credentials in agent VMs — managed identity for Foundry + ADO

---

## Out of Scope (V1)

- Multi-tenant / team collaboration (V2)
- Agent-to-agent orchestration / swarms (V2 — infrastructure is ready, UI is not)
- Custom MCP server hosting inside sandboxes (V2)
- Computer-use / browser agents (V2)
- Billing / usage metering (V2)
