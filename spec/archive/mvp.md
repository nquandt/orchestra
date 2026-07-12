# MVP Scope

## Goal

Ship a working end-to-end slice: **one user can log in, pick an Azure DevOps repo, describe a task, watch an agent work on it live, and resume a paused session.**

No multi-tenancy. No teams. No swarms. Just the core loop, done well.

---

## User Stories

### Auth
- **US-01** As a user, I can sign in with my corporate Entra ID account.
- **US-02** As a user, I am redirected to the app after login and see my dashboard.
- **US-03** As an unauthenticated user, all routes redirect me to login.

### Repo Browsing
- **US-04** As a user, I can browse my Azure DevOps organizations, projects, and repositories.
- **US-05** As a user, I can select a repo and branch to target for a job.

### Job Creation
- **US-06** As a user, I can describe a task in natural language and submit it.
- **US-07** As a user, I can select which Foundry model deployment to use.
- **US-08** As a user, I can see the job transition from `Queued → Provisioning → Running`.

### Live Agent Observation
- **US-09** As a user, I can watch the agent's output stream in real time (message text, tool calls).
- **US-10** As a user, I can see which tool is currently running (read, bash, edit, write).
- **US-11** As a user, I can see a diff preview when the agent edits a file.

### Human-in-the-Loop
- **US-12** As a user, I am notified when the agent needs my input (confirm, select, free text).
- **US-13** As a user, I can respond to HITL prompts from the browser without a terminal.
- **US-14** As a user, my response is relayed to the agent and it continues.

### Pause / Resume
- **US-15** As a user, I can pause a running job; the sandbox is snapshotted automatically.
- **US-16** As a user, I can resume a paused job and continue from exactly where it left off.
- **US-17** As a user, I can view the session log of a completed or paused job.

### Dashboard
- **US-18** As a user, I can see all my jobs and their statuses.
- **US-19** As a user, I can cancel a running or paused job and the sandbox is cleaned up.

---

## MVP Acceptance Criteria

| Criterion | How to verify |
|-----------|--------------|
| Login works end-to-end | Sign in with Entra → lands on dashboard |
| ADO repo list loads | At least one org/project/repo browseable |
| Job creation provisions a sandbox | `aca sandbox list` shows a sandbox after submit |
| Agent works with Foundry | pi resolves a model from Azure Foundry via managed identity (no API key env var) |
| Live streaming works | Message text appears in browser within 2s of generation |
| HITL works | Confirm dialog appears, user clicks Yes, agent continues |
| Pause snapshots sandbox | `aca sandbox list` shows sandbox in suspended/snapshotted state |
| Resume restores state | Resumed job continues conversation from same session |
| Cleanup works | Cancelled job → sandbox is deleted |

---

## Out of Scope for MVP

| Feature | Rationale |
|---------|-----------|
| Multiple concurrent jobs per user | UI complexity; infra cost; deprioritized |
| Team sharing / job handoff | V2 feature |
| Agent swarm / multi-sandbox jobs | V2 — primitives exist, UI doesn't |
| Custom egress allow-lists per job | V2 — hardcode sensible defaults for MVP |
| Session branching / forking in UI | V2 — backend supports it via pi SDK |
| MCP server hosting | V2 |
| Mobile / responsive UI | V2 |
| Billing / usage metering | V2 |

---

## MVP Component Checklist

### Infrastructure
- [ ] Aspire AppHost project created
- [ ] Azure SQL resource defined in Aspire
- [ ] Service Bus resource defined in Aspire
- [ ] Azure Blob Storage for session artifacts defined
- [ ] Aspire publish/deploy config targeting ACA

### Worker Image
- [ ] Dockerfile: node:24 + pi + pi-azure-foundry
- [ ] Startup script: configure extension → clone ADO repo → start pi RPC
- [ ] WebSocket shim wrapping pi RPC stdin/stdout
- [ ] Sandbox group created in Azure with system managed identity
- [ ] pi-azure-foundry config baked in (resource/project IDs, no keys)
- [ ] Foundry resource grants managed identity `Cognitive Services OpenAI User` role

### Orchestrator API
- [ ] Entra ID JWT validation middleware
- [ ] ADO REST client (repo browsing)
- [ ] ACA Sandbox client (create / snapshot / resume / delete)
- [ ] RPC Bridge (WebSocket to sandbox)
- [ ] Job entity + EF Core + Azure SQL
- [ ] Service Bus publisher (RPC events → bus)
- [ ] SSE endpoint for frontend event stream
- [ ] HITL relay endpoints

### Web Frontend
- [ ] MSAL login flow
- [ ] Dashboard (job list)
- [ ] New Job form (ADO picker + task input + model selector)
- [ ] Job View (streaming output, tool panel)
- [ ] HITL dialog widgets (confirm, select, input)
- [ ] Pause / Resume / Cancel buttons
- [ ] Session log viewer

---

## Suggested Build Order

1. **Worker image** — get pi running in a sandbox with Foundry model access (manual test first)
2. **Orchestrator skeleton** — Aspire AppHost + auth + health endpoint
3. **Sandbox lifecycle** — Orchestrator can provision, connect, and delete sandboxes
4. **RPC bridge** — Orchestrator can send a prompt and stream events back
5. **Frontend shell** — Login, dashboard, job view with hard-coded data
6. **Wire frontend to API** — Real job submission, real event streaming
7. **ADO integration** — Repo picker
8. **HITL** — Confirm/select/input widgets
9. **Pause/resume** — Snapshot + restore flow
10. **Polish + hardening** — Error states, cleanup, job cancellation
