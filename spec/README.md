# Orchestra — Project Spec

> **Orchestra** is an always-on, cloud-hosted orchestration platform for agentic workloads. It runs a custom coding agent (`@orchestra/agent`, see `src/Orchestra.Agent/`) in Azure Container Apps Sandboxes, uses Azure AI Foundry for model access, and exposes a web UI so developers can launch, observe, and collaborate with coding agents without leaving a laptop running.

> **Note:** This directory was written pre-build ("Status: Pre-build — spec phase" below) and has not been kept in sync with implementation since. In particular, docs here describing "pi" / "pi-azure-foundry" as the sandbox agent harness are stale — the worker now runs `@orchestra/agent`, a purpose-built replacement (see `src/Orchestra.Agent/README.md`). There is no OpenSpec change proposal for that rewrite; OpenSpec itself is not an adopted process in this repo (see `docs/references/openspec.md` — status: future exploration).

---

## Document Map

| Doc | What it covers |
|-----|----------------|
| [vision.md](vision.md) | Why we're building this, inspiration, north-star goals |
| [architecture.md](architecture.md) | System components, data flows, deployment topology |
| [mvp.md](mvp.md) | Scoped MVP, user stories, acceptance criteria |
| [security.md](security.md) | Identity, managed identity, egress, secrets |
| [infra.md](infra.md) | Bicep cloud topology, docker-compose local dev |
| [tasks.md](tasks.md) | Self-orchestrating work queue, task graph, scheduler |
| [task-job-lifecycle.md](task-job-lifecycle.md) | Tasks triggering jobs, retries, PR merge gate (`InReview` → events pipeline) |
| [api-processor-boundary.md](api-processor-boundary.md) | API vs Processor responsibilities — CRUD/provision direct; lifecycle/PR via Processor (ADR-11) |
| [task-notes.md](task-notes.md) | Agent notes on tasks (`orca task note`, `ResultSummary`, validation workflows) |
| [limits-and-concurrency.md](limits-and-concurrency.md) | Human-steered concurrency: features, caps, spawn limits, auto-run vs propose |
| [roles.md](roles.md) | Agent roles (PO, Architect, Engineer, Reviewer), team model, feedback loops |
| [events-and-git.md](events-and-git.md) | EDA, sandbox layout, worker git/handoff, API-driven PR creation (GitHub/ADO) |
| [worker-sdk.md](worker-sdk.md) | TypeScript SDK worker architecture (replaces shim) — bidirectional messaging |
| [agent-harness.md](agent-harness.md) | `@orchestra/harness` — shared session runtime (Worker + local CLI) |
| [agent-clients.md](agent-clients.md) | `@orchestra/agent-client` — local/remote session API for TUI and Tauri |
| [agent-tui.md](agent-tui.md) | `orca agent` interactive TUI — commands, layout, keyboard |
| [behaviors/README.md](behaviors/README.md) | **Behavior catalog** — expected behaviors, test tiers, how to add tests |
| [agent-context.md](agent-context.md) | Context limits — rolling memory, prompt composition, continuation policy |
| [command-pattern.md](command-pattern.md) | `/command (args)` grammar — shared parser, TUI slash commands, CLI dispatch |
| [events-feed-ui.md](events-feed-ui.md) | Global events activity feed UI spec |
| [ui-navigation.md](ui-navigation.md) | Web UI routing architecture, version display, navigation patterns |
| [cli.md](cli.md) | `orca` CLI spec — agent-facing command interface for task management, git, and dogfooding |
| [openspecs/experimental-ast-aware-edit-tool.md](openspecs/experimental-ast-aware-edit-tool.md) | OpenSpec for an experimental AST-aware edit tool for the agent runtime |
| [openspecs/ripgrep-search-tool.md](openspecs/ripgrep-search-tool.md) | OpenSpec for evaluating ripgrep as a future replacement for grep |
| [decisions.md](decisions.md) | Open questions, ADRs, trade-off log |
| [deploy-ci.md](deploy-ci.md) | GitHub Actions deploy (OIDC, secrets, workflow) |
| [TODO-public-ification.md](TODO-public-ification.md) | Checklist before public GitHub repo + JSR publish |

---

## Quick Orientation

```
User (browser)
  └─ Web Frontend (React / Blazor)
       └─ Orchestrator API (ASP.NET Core)
            ├─ Azure DevOps API  ← repo browsing
            ├─ ACA Sandbox Service  ← provisions worker VMs
            │    └─ Worker Sandbox  ← @orchestra/agent (in-process, no RPC shim)
            │         └─ Azure AI Foundry  ← model completions (managed identity or api-key)
            ├─ Azure Service Bus  ← event streaming
            └─ Azure SQL  ← job / session state
```

## Status

🟡 **Pre-build — spec phase.** No code yet. Refine these docs before writing a line.
