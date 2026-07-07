# Roadmap — Horizon Outlook

> Written 2026-07 from a full architecture review. This is the *sequencing* document: what we do now, next, and later, and why in that order. Vision lives in [vision.md](vision.md); the task-graph design in [tasks.md](tasks.md); roles in [roles.md](roles.md).
>
> Framing: Orchestra is **three products that must stay separable** —
> 1. a **coding agent** (`@orchestra/agent` + harness — could exist without Orchestra),
> 2. a **work-graph platform** (API/Processor/tasks — could orchestrate any agent),
> 3. a **tool** (`orca`) that composes the two for humans, agents, and CI alike.
>
> Every boundary decision should answer: *which of the three does this belong to?*

---

## Now — Consolidation (unblocks everything after)

| Item | Why now | Tracking |
|------|---------|----------|
| Spec triage: keep-true docs vs `spec/archive/` | Agents read specs as context; stale pi/RPC-era docs actively mislead them | this pass |
| Purge `DELETE/`, finish public-ification Phase A (history secrets audit) | Repo is about to go public; JSR OIDC publish depends on it | [TODO-public-ification.md](TODO-public-ification.md) |
| Generated TS API contract (OpenAPI → types for Cli/Web/Worker) | Hand-copied types are the #1 cross-stack drift risk once agents write consumer code | ADR-14 |
| Split `Orchestra.Shared` → Domain / Data / Orchestration; modularize `Program.cs` in Api + Processor | Scheduler/roles/limits work lands in the orchestration layer; split before it grows | ADR-13 |

## Next — Close the loop (the system starts feeding itself)

Ordered by dependency:

1. **Scheduler** — a Processor-driven tick that promotes `ready` tasks (dependencies met) into provisioned jobs. The DAG schema already exists (`dependencies`, `dependencyRule`); this is the keystone that turns the task board into an engine. Design: [tasks.md](tasks.md).
2. **Enforced limits** — spawn caps, concurrency caps, auto-run vs propose, built *into the scheduler* (not advisory). Safety rail required before any agent-created task can trigger a job. Design: [limits-and-concurrency.md](limits-and-concurrency.md).
3. **Failure → task feedback loop** — a failed job or pipeline-gate failure can create a follow-up task carrying the failure context (events, log excerpts, task notes). This is the first genuinely self-feeding behavior.
4. **Engineer + Reviewer role pair** — a Reviewer-role agent reviews the PR (via existing `PullRequestService` plumbing) before a human sees it. Start with exactly two roles, not the full five-role team. Design: [roles.md](roles.md).

## Later — Autonomy scaffolding

- **Task decomposition by a PO-role agent** — schema-supported already (`parentId`, `createdBy: agent:<jobId>`); gated on limits + scheduler being solid.
- **Memory loop** — agents *read* prior task notes / ADRs relevant to a new task (start naive: inject recent notes for the project into the prompt).
- **Behavior-tier evals as the regression gate for agent changes** — extend [behaviors/README.md](behaviors/README.md) tiers; agent changes should not merge without behavior tests, same as code changes.
- **Multi-provider models** via the existing `ModelProvider` seam (Foundry is currently the only real provider; `ScriptedProvider` proves the seam works).

## Standing rules (apply at every horizon)

- **Specs must match reality or move to `spec/archive/`.** Same cultural weight as the migration rules in AGENTS.md.
- **`orca` is the single surface.** New capability = API endpoint + `orca` subcommand together, for humans and agents alike (see AGENTS.md "Debugging & operations").
- **Protect the TS layering:** Agent → Harness → AgentClient → consumers. The TUI talks to the agent stack only through AgentClient; CLI platform commands talk to the platform only through `lib/api.ts`.
- **Structured records over text parsing** (AGENTS.md) — autonomy features especially must consume events/rows, never parse prompts or logs.
