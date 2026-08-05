# Orchestra — Project Spec

> **Orchestra** is an always-on, cloud-hosted orchestration platform for agentic workloads. It runs a custom coding agent (`@orchestra/agent`, see `src/Orchestra.Agent/`) in Azure Container Apps Sandboxes, uses Azure AI Foundry for model access, and exposes a web UI so developers can launch, observe, and collaborate with coding agents without leaving a laptop running.

> **Note:** Triaged 2026-07-07, re-swept 2026-07-11 — docs in this directory are kept true to the implementation. Superseded pre-build designs (pi/RPC/WebSocket-shim era) live in [`archive/`](archive/); superseded ADRs are marked ⚫ in [decisions.md](decisions.md). Standing rule ([roadmap.md](roadmap.md)): a spec that no longer matches reality is either fixed or moved to `archive/`.

---

## Document Map

| Doc | What it covers |
|-----|----------------|
| [vision.md](vision.md) | Why we're building this, inspiration, north-star goals |
| [roadmap.md](roadmap.md) | Horizon outlook — now / next / later sequencing and standing rules |
| [architecture.md](architecture.md) | System components, data flows, deployment topology |
| [security.md](security.md) | Identity, managed identity, egress, secrets |
| [infra.md](infra.md) | Bicep cloud topology, docker-compose local dev |
| [tasks.md](tasks.md) | Self-orchestrating work queue, task graph, scheduler |
| [task-job-lifecycle.md](task-job-lifecycle.md) | Tasks triggering jobs, retries, PR merge gate (`InReview` → events pipeline) |
| [api-processor-boundary.md](api-processor-boundary.md) | API vs Processor responsibilities — CRUD/provision direct; lifecycle/PR via Processor (ADR-11) |
| [task-notes.md](task-notes.md) | Agent notes on tasks (`orca task note`, `ResultSummary`, validation workflows) |
| [limits-and-concurrency.md](limits-and-concurrency.md) | Human-steered concurrency: features, caps, spawn limits, auto-run vs propose |
| [roles.md](roles.md) | Agent roles (PO, Architect, Engineer, Reviewer), team model, feedback loops |
| [events-and-git.md](events-and-git.md) | EDA, sandbox layout, worker git/handoff, API-driven PR creation (GitHub/ADO) |
| [agent-harness.md](agent-harness.md) | `@orchestra/harness` — shared session runtime (Worker + local CLI) |
| [agent-clients.md](agent-clients.md) | `@orchestra/agent-client` — local/remote session API for TUI and Tauri |
| [agent-tui.md](agent-tui.md) | `orca agent` interactive TUI — commands, layout, keyboard |
| [behaviors/README.md](behaviors/README.md) | **Behavior catalog** — expected behaviors, test tiers, how to add tests |
| [pipeline-contract.md](pipeline-contract.md) | **Pipeline setup guide** — `.orchestra/pipeline.yaml` best practices for repo owners (sandbox vs CI, generated artifacts, agent integration) |
| [sandbox-validation-architecture.md](sandbox-validation-architecture.md) | **Sandbox validate + Docker plan** — push-before-validate, ACR shim (verify/produce), reconciliation, observability, rollout |
| [sandbox-docker.md](sandbox-docker.md) | Docker in sandboxes — worker dind, pipeline `docker` capability, tiers/egress constraints |
| [agent-context.md](agent-context.md) | Context limits — rolling memory, prompt composition, continuation policy |
| [command-pattern.md](command-pattern.md) | `/command (args)` grammar — shared parser, TUI slash commands, CLI dispatch |
| [events-feed-ui.md](events-feed-ui.md) | Global events activity feed UI spec |
| [ui-navigation.md](ui-navigation.md) | Web UI routing architecture, version display, navigation patterns |
| [cli.md](cli.md) | `orca` CLI spec — agent-facing command interface for task management, git, and dogfooding |
| [openspecs/access-control.md](openspecs/access-control.md) | OpenSpec for tenancy + authorization — shared/dedicated tenants, principals, teams, declarative agent identities, capability + spend governance, audit log |
| [openspecs/local-stack.md](openspecs/local-stack.md) | OpenSpec for a production-shaped local stack — compose, emulators, deterministic seeding, and the full-regression script |
| [openspecs/agent-definitions.md](openspecs/agent-definitions.md) | OpenSpec for agent definitions — file-defined model+prompt bundles selectable from `/model` |
| [openspecs/experimental-ast-aware-edit-tool.md](openspecs/experimental-ast-aware-edit-tool.md) | OpenSpec for an experimental AST-aware edit tool for the agent runtime |
| [openspecs/ripgrep-search-tool.md](openspecs/ripgrep-search-tool.md) | OpenSpec for evaluating ripgrep as a future replacement for grep |
| [openspecs/remote-sessions.md](openspecs/remote-sessions.md) | OpenSpec for `orca agent tui --remote` — interactive sessions on cloud sandboxes, branch-mediated sync |
| [openspecs/session-attach.md](openspecs/session-attach.md) | OpenSpec for detach/attach — reconnect to running remote sessions, session listing |
| [openspecs/sessions-web-ui.md](openspecs/sessions-web-ui.md) | OpenSpec for the web UI sessions view — live transcript via shared event-reducer |
| [openspecs/acp-harness.md](openspecs/acp-harness.md) | 🟡 Phase 1 delivered — the Agent Client Protocol, both sides, against our own agent at parity (`orca-acp`). External CLIs (`opencode`/`copilot`) are phase 3 (ADR-20) |
| [openspecs/agent-modes.md](openspecs/agent-modes.md) | 🟢 Delivered — `agent`/`plan`/`ask` enforced by tool gating, the `harness.plan` record, and the session mode switcher (ADR-20) |
| [openspecs/harness-selection.md](openspecs/harness-selection.md) | 🟢 Delivered — harness + mode per job/session: `Jobs.Harness`, `Jobs.AgentMode` (migration 003), worker registry (ADR-20) |
| [decisions.md](decisions.md) | Open questions, ADRs, trade-off log |
| [deploy-ci.md](deploy-ci.md) | GitHub Actions deploy (OIDC, secrets, workflow) |
| [../HANDOFF.md](../HANDOFF.md) | **Start here** — current state of the system, what remains to be feature-complete, deploy situation |
| [../HANDOFF-access-control.md](../handoffs/HANDOFF-access-control.md) | Implementation handoff for ADR-16 — phased plan, invariants, gotchas, product calls |
| [../HANDOFF-access-control-phase7.md](../handoffs/HANDOFF-access-control-phase7.md) | **Current** access-control handoff — phases 1–6 shipped, what phase 7 inherits |
| [../HANDOFF-access-control-phase6.md](../handoffs/archive/HANDOFF-access-control-phase6.md) | Historical — the phase-6 brief, delivered; its "things that will bite you" still apply |
| [TODO-public-ification.md](TODO-public-ification.md) | Checklist before public GitHub repo + JSR publish |

---

## Quick Orientation

```
User (browser)
  └─ Web Frontend (React SPA, served by API)
       └─ Orchestrator API (ASP.NET Core)
            ├─ Azure DevOps API  ← repo browsing
            ├─ ACA Sandbox Service  ← provisions worker VMs
            │    └─ Worker Sandbox  ← @orchestra/agent (in-process, no RPC shim)
            │         └─ Azure AI Foundry  ← model completions (managed identity or api-key)
            ├─ Azure Service Bus  ← event streaming
            └─ Azure SQL  ← job / session state
```

## Status

🟢 **Built and iterating.** The platform, agent stack, and CLI are implemented and deployed. Docs in this directory are kept true to the implementation; anything describing a superseded design lives in [`archive/`](archive/) (see the standing rule in [roadmap.md](roadmap.md)).
