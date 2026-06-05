# Limits, Concurrency & Human Steering

> **Status: draft outline — not yet written.**  
> This file is a placeholder for dogfooding. An agent job should expand this into a full spec.

## Why this doc exists

Orchestra needs explicit policy so humans steer at the right gates while agents work continuously — without unbounded sandboxes, runaway task spawn, or agents starting work humans never approved.

## Outline (to be filled in)

1. **Work hierarchy** — Feature (human starts) → Task (auto-runs under active feature) → Subtask (agent may create, spawn limits apply)
2. **Who may start what** — Humans activate features; agents may propose features and create tasks but never start features
3. **Auto-run vs wait-for-human** — Defaults by task type/role; what runs when a human kicks off a feature
4. **Follow-up tasks** — Minor (auto within budget) vs major (pending-review / evaluation queue) vs feature-level (propose only)
5. **Concurrency caps** — Global, per-project, per-feature; scheduler behavior when limits hit (stay `ready`, retry)
6. **Spawn limits** — Max subtasks per job, per feature per hour, max graph depth
7. **Scheduler gating** — Preconditions before provisioning a sandbox
8. **API / CLI surface** — Fields, commands, enforcement (human-only feature start)
9. **Events & observability** — `task.blocked`, `feature.started`, pending-review queue
10. **Implementation phases** — What ships when; how one-off Jobs UI jobs relate to the task graph

## Related docs

- [tasks.md](tasks.md) — task graph and scheduler
- [roles.md](roles.md) — role defaults
- [cli.md](cli.md) — `orca` commands

## Open questions

- Exact default limits (global / project / feature concurrency)
- Whether agents can mark tasks `wait-for-human` or only humans can
- Evaluation queue UX for major follow-ups
