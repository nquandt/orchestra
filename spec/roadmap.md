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

1. ✅ **Scheduler** (2026-07-10, ADR-15) — implemented event-driven rather than as a tick, to preserve the scale-to-zero Processor: `task.schedule` messages on the `job-events` queue wake the Processor via the existing KEDA rule; at-cap tasks retry via Service Bus scheduled delivery. Design: [tasks.md](tasks.md).
2. ✅ **Enforced limits (first slice)** (2026-07-10) — global + per-project concurrency caps enforced inside the scheduler at provision time (`SchedulerPolicy`), never advisory. Feature/user caps and spawn budgets remain (P3/P4 in [limits-and-concurrency.md](limits-and-concurrency.md)).
3. ✅ **Failure → task feedback loop** (2026-07-10) — a failed task-linked job or PR closed without merge creates one human-gated follow-up task carrying the failure context (error, summary, branch/PR, original description). First self-feeding behavior; details in [task-job-lifecycle.md](task-job-lifecycle.md).
4. ✅ **Engineer + Reviewer role pair** (2026-07-11) — `pr.created` on a task-linked job spawns an auto-continue Reviewer task; the reviewer agent reviews the diff and posts findings as a PR comment (`orca job pr-comment`) before a human sees it. Read-only is prompt-level for now; captured-diff-as-PR-suggestions is the noted alternative to tool blocking. Design + slice status: [roles.md](roles.md).

(The agent-facing `create_task` tool decision (TQ-02) is deliberately deferred until after items 3–4 prove the scheduler under load.)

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
