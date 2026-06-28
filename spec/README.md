# Orchestra — Project Spec

> **Orchestra** is an always-on, cloud-hosted orchestration platform for agentic workloads. It wraps [pi](https://pi.dev) in Azure Container Apps Sandboxes, uses Azure AI Foundry for model access, and exposes a web UI so developers can launch, observe, and collaborate with coding agents without leaving a laptop running.

---

## Document Map

| Doc | What it covers |
|-----|----------------|
| [vision.md](vision.md) | Why we're building this, inspiration, north-star goals |
| [architecture.md](architecture.md) | System components, data flows, deployment topology |
| [mvp.md](mvp.md) | Scoped MVP, user stories, acceptance criteria |
| [security.md](security.md) | Identity, managed identity, egress, secrets |
| [infra.md](infra.md) | Aspire AppHost, Azure resources, local vs cloud |
| [tasks.md](tasks.md) | Self-orchestrating work queue, task graph, scheduler |
| [task-job-lifecycle.md](task-job-lifecycle.md) | Tasks triggering jobs, retries, PR merge gate (`InReview` → events pipeline) |
| [task-notes.md](task-notes.md) | Agent notes on tasks (`orca task note`, `ResultSummary`, validation workflows) |
| [limits-and-concurrency.md](limits-and-concurrency.md) | Human-steered concurrency: features, caps, spawn limits, auto-run vs propose |
| [roles.md](roles.md) | Agent roles (PO, Architect, Engineer, Reviewer), team model, feedback loops |
| [events-and-git.md](events-and-git.md) | EDA, sandbox layout, worker git/handoff, API-driven PR creation (GitHub/ADO) |
| [worker-sdk.md](worker-sdk.md) | TypeScript SDK worker architecture (replaces shim) — bidirectional messaging |
| [events-feed-ui.md](events-feed-ui.md) | Global events activity feed UI spec |
| [ui-navigation.md](ui-navigation.md) | Web UI routing architecture, version display, navigation patterns |
| [cli.md](cli.md) | `orca` CLI spec — agent-facing command interface for task management, git, and dogfooding |
| [decisions.md](decisions.md) | Open questions, ADRs, trade-off log |

---

## Quick Orientation

```
User (browser)
  └─ Web Frontend (React / Blazor)
       └─ Orchestrator API (ASP.NET Core)
            ├─ Azure DevOps API  ← repo browsing
            ├─ ACA Sandbox Service  ← provisions worker VMs
            │    └─ Worker Sandbox  ← pi + pi-azure-foundry running in RPC mode
            │         └─ Azure AI Foundry  ← model completions (managed identity)
            ├─ Azure Service Bus  ← event streaming
            └─ Azure SQL  ← job / session state
```

## Status

🟡 **Pre-build — spec phase.** No code yet. Refine these docs before writing a line.
