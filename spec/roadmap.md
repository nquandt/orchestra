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

5. ✅ **Remote sessions v1** (2026-07-13) — `orca agent tui --remote`: interactive agent sessions on cloud sandboxes with branch-mediated collaboration (per-turn commit/push, pre-turn sync of human pushes, explicit `/pr`), a first-class `/api/sessions` surface (sessions are not jobs), and phase-tracked connecting UI. Verified end-to-end against the deployment. Design: [openspecs/remote-sessions.md](openspecs/remote-sessions.md).
6. **Session attach/detach** — quit the TUI without killing the session; `--attach` + `orca session list` reconnect with full transcript rehydration. Also the first real exercise of the mid-session collaboration loop (pull session branch → push edit → `[[remote-sync]]` hint next turn) against the deployment. Spec: [openspecs/session-attach.md](openspecs/session-attach.md).
7. **Sessions web UI** — `/sessions` list + live transcript detail view via the shared event-reducer (doubles as the `JobView` reducer migration). Spec: [openspecs/sessions-web-ui.md](openspecs/sessions-web-ui.md).

8. **Access control + tenancy** (phases 1–6 shipped 2026-07-31; 7–8 remain) — the platform was single-trust-domain: every authenticated user could read and steer every project, job, task, and session, and worker sandboxes shared one unbounded credential. Introduces tenants (one codebase, `shared` multi-tenant host or `dedicated` tenant-locked deployment), principals covering users *and* agents, teams, per-project grants, actor-based visibility defaults, structured provenance, an authority audit log, and declarative agent identities with default-deny capabilities and spend caps. **Sequenced governance-first** — capability and budget enforcement land before human sharing UX, because the factory risk is an unattended agent's blast radius, not a colleague reading a session. Prerequisite for hosting anyone but ourselves. **As of phase 5 every repository query is tenant-scoped by compiler enforcement** (ADR-17), and **as of phase 6 the row-level rules — visibility, session shares, project and agent grants — are enforced in the same predicate helper**, with the 404-unreadable / 403-forbidden conventions at the endpoints (ADR-18). The hosting postures and the web surfaces are phases 7–8. Spec: [openspecs/access-control.md](openspecs/access-control.md) · handoff: [HANDOFF-access-control-phase7.md](../handoffs/HANDOFF-access-control-phase7.md).

## Later — Autonomy scaffolding

- **Task decomposition by a PO-role agent** — schema-supported already (`parentId`, plus agent provenance — `createdBy: agent:<jobId>` today, `ActorType`/`TriggeredByJobId` after [openspecs/access-control.md](openspecs/access-control.md)); gated on limits + scheduler being solid.
- **Memory loop** — agents *read* prior task notes / ADRs relevant to a new task (start naive: inject recent notes for the project into the prompt).
- **Behavior-tier evals as the regression gate for agent changes** — extend [behaviors/README.md](behaviors/README.md) tiers; agent changes should not merge without behavior tests, same as code changes.
- **Multi-provider models** via the existing `ModelProvider` seam (Foundry is currently the only real provider; `ScriptedProvider` proves the seam works).
- ~~**Agent modes + pluggable harnesses**~~ — **delivered 2026-08-05** (ADR-20). `agent`/`plan`/`ask` are enforced by tool gating everywhere, and **the Agent Client Protocol is now the default path for worker sandboxes**: a job or remote session with no harness of its own runs `@orchestra/agent` as a subprocess over ACP. The local TUI stays in-process, and in-process remains the reference implementation the parity gate diffs against (`scripts/verify-acp-parity.sh`). Specs: [openspecs/agent-modes.md](openspecs/agent-modes.md) 🟢 · [openspecs/harness-selection.md](openspecs/harness-selection.md) 🟢 · [openspecs/acp-harness.md](openspecs/acp-harness.md) 🟢.

  **Why the default moved.** The alternative to ACP is an adapter per agent on the market, or an adapter SDK consumers implement themselves. That argument only holds if the ACP path is the one we rely on — a path used by nobody rots, and phase 1's opt-in `orca-acp` proved it by running with an empty system prompt and reporting zero spend behind a green gate. See ADR-20 decision 5.

  **Phase 3 — opencode / Copilot CLI — remains**, and is now mostly a registry row: `session/set_config_option`, `usage_update`, resume and the mode surface are all implemented and exercised daily. What is genuinely open is Q-01 (managed-identity token refresh under an agent that reads a static key), `session/request_permission` (unnecessary for an agent we gate at tool construction, required for one we do not), and the input/output token split, which ACP does not model — so a third-party agent's `Jobs.InputTokens` reads 0 unless it reports cost.

## Standing rules (apply at every horizon)

- **Specs must match reality or move to `spec/archive/`.** Same cultural weight as the migration rules in AGENTS.md.
- **`orca` is the single surface.** New capability = API endpoint + `orca` subcommand together, for humans and agents alike (see AGENTS.md "Debugging & operations").
- **Protect the TS layering:** Agent → Harness → AgentClient → consumers. The TUI talks to the agent stack only through AgentClient; CLI platform commands talk to the platform only through `lib/api.ts`.
- **Structured records over text parsing** (AGENTS.md) — autonomy features especially must consume events/rows, never parse prompts or logs.
