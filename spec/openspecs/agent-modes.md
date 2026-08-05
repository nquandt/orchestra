# OpenSpec: Agent modes — plan, ask, agent

**Status:** 🟢 Delivered — 2026-08-05. All three modes, enforced by tool gating, in the harness, the API, the CLI, the TUI and the web.
**Owner:** Agent harness / Web
**Date:** 2026-08-05

Verified against a live plan-mode session: the agent published a seven-step plan, found `write`
absent, said so, told the user to switch to Agent mode, and left the working tree byte-identical.

## Summary

Add `AgentMode = "agent" | "plan" | "ask"` — a per-session, mid-session-switchable mode that changes **which tools the agent has**, what prompt it runs under, and whether it publishes a plan the user can read before anything is written.

Enforcement is tool gating, not prompt text. The mechanism already exists and costs almost nothing: `loop.ts` reads `state.tools` fresh on every turn (lines 36, 87, 173), which is the same property that let `setSystemPrompt` be a plain mutator in [agent-definitions.md](agent-definitions.md).

The vocabulary is taken from ACP's session modes (`ask`, `architect`, `code`) rather than invented, so the mode switcher means the same thing whether the session runs `@orchestra/agent` or an external ACP agent ([acp-harness.md](acp-harness.md)). We keep `agent`/`plan` as the ids over ACP's `code`/`architect` because they are what the UI must say to a non-developer, and map to ACP's ids at the adapter boundary.

## Problem

- **Sessions are becoming a teaching surface.** Colleagues without a local IDE or agent boot into a prepared repo and work there — that is what the file tree and changes diff were built for. Two things are missing: the ability to have the agent *explain* a repo without touching it, and the ability to *read a plan before it runs*. Both are the difference between a session someone can learn in and one they can only watch.
- **There is no tool gating anywhere in the codebase.** No `allowedTools`, no permission mode, no `canUseTool` callback. `buildTools()` (`Agent/src/tools/index.ts:10`) returns the same seven tools unconditionally, and `agent-harness.ts:538` calls it unconditionally.
- **Consequently "read-only" is currently a fiction where it matters.** `RoleActions.ReadOnly` (`Domain/Models/Capabilities.cs:67-113`) gates *Orchestra API verbs* — open a PR, create a task. It does not gate the agent's tools. The Reviewer role is documented as read-only and `JobCapabilityResolver.cs:155-167` notes this was previously prompt-only, but a reviewer agent can still call `edit` and `write` on the checkout. Nothing stops it.
- `HarnessMode = interactive | autonomous` is unrelated and must not be overloaded — it is about *who supplies follow-ups*, not *what the agent may do*.

## Goals

- Three modes, enforced by the tool set the model is offered:

| Mode | Tools | Publishes plan | Prompt profile |
|---|---|---|---|
| `agent` | read, grep, glob, bash, **write, edit, git-commit** | no | current (unchanged) |
| `plan` | read, grep, glob, allowlisted bash, **plan** | **yes** | planning directive |
| `ask` | read, grep, glob, allowlisted bash | no | conversational |

- **`agent` is the default and is today's behavior exactly.** A session with no mode set behaves as it does now.
- Mid-session switching, in the TUI and the web, without restarting the session or losing history.
- A `harness.plan` event so the plan is a **structured record**, not text parsed out of the transcript (AGENTS.md standing rule).
- The same three ids work under an ACP harness, mapped to that agent's native modes where it has them.

## Non-goals

- **Per-tool interactive approval.** ACP's canonical `ask` means "request permission before making any changes", which needs a per-tool-call approval UI in the web session and a way to block a turn on a human. That is `ask` v2 — reserved deliberately under the same mode id so it does not have to be renamed later.
- Per-agent-definition tool allowlisting — already deferred in [agent-definitions.md](agent-definitions.md)'s non-goals, and unchanged by this spec.
- Plan *approval* as a gate (agent may not proceed until a human accepts the plan). Worth building; a separate change. Here the plan is published and readable, and the user acts on it by switching mode.
- Sandboxing bash properly. See "Honest limits".

## Mode switching

```typescript
// Orchestra.Agent/src/session.ts — alongside setModel / setSystemPrompt
setTools(tools: ToolDefinition[]): void;

// Orchestra.Agent/src/tools/index.ts — replaces the unconditional buildTools()
export function buildToolsForMode(mode: AgentMode): ToolDefinition[];
```

`AgentHarness.setMode(mode)` then does what `setModel` already does for its axis: `session.setTools(buildToolsForMode(mode))`, swap the prompt directive, emit `harness.mode_changed`. Because `loop.ts` re-reads `state.tools` per turn, no plumbing changes in the loop.

A tool absent from `state.tools` is refused by construction, not by policy: dispatch is `state.tools.find(t => t.name === call.name)` at `loop.ts:173`, which already produces an error result for an unknown name. A model that tries to write in plan mode gets a tool error and can adapt — the correct behavior, and one the model sees rather than one that silently fails.

**Switching modes does not clear history.** Moving `plan` → `agent` after reading a plan is the primary flow, and the whole value is that the agent keeps what it learned.

## The plan record

Add to the `HarnessEvent` union (`Harness/src/types.ts:80-105`), shaped after ACP's plan payload so translation is the identity function:

```typescript
| { type: "harness.plan"; turnId: number; entries: PlanEntry[]; timestamp: number }
| { type: "harness.mode_changed"; mode: AgentMode; timestamp: number }

export interface PlanEntry {
  content: string;
  priority: "high" | "medium" | "low";
  status: "pending" | "in_progress" | "completed";
}
```

**Full replacement on every update.** Each `harness.plan` carries the complete entry list and supersedes the last one entirely. That is ACP's rule for its clients, and following it means the web renders both harnesses with one code path, and a client that joins late or replays from `JobEvents` converges on the same plan without needing every intermediate event.

For `@orchestra/agent` the plan comes from a `plan` tool available only in plan mode — the agent writes its plan through it, which also gives the model an explicit, legible action rather than a convention about markdown headings. For an ACP agent it is a direct translation of the `plan` session update. Same event on the wire either way.

### Registration (do not skip)

- `SbHarnessSink.emit` (`Worker/src/harness-adapter.ts`) ends in `default: await this.ctx.emit(event.type, event)`, so both new types pass through to Service Bus verbatim. Nothing to add.
- `mapJobEventToHarnessEvent` (`AgentClient/src/remote/remote-session.ts:44`) ends in `default: return null`. **Both types must be added to its pass-through case list** (`:78-95`) or they are silently dropped at the client — persisted in SQL, replayed on attach, never rendered. No test of the emitting side catches this.

## Web UI

- **Mode switcher** — a segmented `Agent · Plan · Ask` control in `components/transcript/Thread.tsx`, in the `Composer`'s note row (`:206-243`). The composer has **zero** controls today, so this is genuinely new surface; `mode` / `onModeChange` land in `Thread`'s prop list (`:32-57`). Gate on `canSteer(meta)` (`SessionView.tsx:149`) — a viewer reads, a collaborator switches.
- **Plan panel** — a third tab (`Plan · Changes · Files`) in the existing tab strip at `components/files/SessionFiles.tsx:86`, reusing the `<aside className="w-[46%]">`, the lazy chunk, and the `localStorage` persistence already wired at `SessionView.tsx:460-474,532-540`. Show a dot on the tab when the plan changes while the tab is not selected — otherwise the feature is invisible to exactly the user it is for.
- **Plan state is replace-on-update panel state, not append-only transcript state**, so it is consumed via `onRawEvent` into a `useSessionPlan` hook modeled directly on `useSessionFs` (`hooks/useSessionFs.ts`) — the same push-not-poll split the transcript already uses (`Thread.tsx:27-31`), and the same precedent `fs_changes` set. It does not go through `reduceHarnessEvent`.
- Mid-session switch: `POST /api/sessions/{id}/mode` → Service Bus command → `harness.setMode()`. Mirrors the existing follow-up command path.

## Honest limits

**The bash allowlist is a weaker guarantee than removing bash, and the spec should not pretend otherwise.** Plan and ask keep bash because losing `git log`, `git diff` and `git show` costs most of how an agent understands a repo before planning — a plan mode that cannot read history produces worse plans, which defeats the point.

The allowlist lives beside `path-filters.ts` in `Agent/src/tools/`, permits a fixed verb set (`ls`, `cat`, `head`, `tail`, `wc`, `file`, `find`, `rg`, `grep`, `git log|diff|status|show|branch`), and **rejects any command containing shell metacharacters** — `;`, `|`, `&`, `&&`, `||`, backticks, `$(`, `>`, `>>`, `<`, newline — rather than trying to parse and validate a compound command. Rejection is on the whole string before any parsing; an allowlist that tries to understand shell grammar is a bug farm.

What this does **not** claim: that a determined model cannot find a read-only-looking binary with a write side effect. It claims that the ordinary paths to modifying the repo — `write`, `edit`, `git-commit`, and shell redirection — are closed. A session that needs a hard guarantee should use `agent` mode in a sandbox it is allowed to dirty, which is what sandboxes are for.

## Consequence worth naming: the Reviewer role

Once tool gating exists, the Reviewer role should run `AgentMode = plan` (via `ResolveAllowedActions`, `JobCapabilityResolver.cs:158-171`). That closes the gap in "Problem" above and is the first thing this machinery actually buys — a role documented as read-only becoming read-only. Note it in [roles.md](../roles.md) as a follow-up; not done in this spec.

## Requirements — implementation

- [x] 1. `AgentMode` defined in **`Agent/src/types.ts`** and re-exported by the harness — the enforcement point is `buildToolsForMode`, and the layering rule is Agent → Harness. `HarnessConfig.agentMode?: AgentMode`.
- [x] 2. `AgentSession.setTools()`; `buildToolsForMode()`; `agent-harness.ts` uses it via `buildModeTools()`.
- [x] 3. Read-only bash allowlist in `Agent/src/tools/readonly-bash.ts`, metacharacter rejection on the whole string before any parsing.
- [x] 4. `plan` tool, registered only in plan mode — and only when an `onPlan` sink exists, because offering it without one would accept a plan and drop it, leaving the model believing the user had seen it.
- [x] 5. Planning and conversational directives in `Harness/src/mode-directive.ts` (a file of its own rather than a branch inside `system-prompt.ts`, which resolves the *profile*, an orthogonal axis).
- [x] 6. Both types in the `HarnessEvent` union **and** in `mapJobEventToHarnessEvent`'s pass-through list.
- [x] 7. `AgentHarness.setMode()`; `POST /api/sessions/{id}/mode`; Service Bus `set_mode`; `/mode` TUI command; **plus `orca session mode <id> <mode>`** — the standing rule is that an endpoint and its `orca` subcommand ship together.
- [x] 8. Web: mode switcher in `Thread.tsx`'s composer, `useSessionPlan`, Plan tab with an unseen dot in `SessionFiles.tsx`, harness shown in the session metadata row, pickers on `NewSessionPage`.
- [x] 9. Tests — the refusals: 35 assertions in `Agent/src/tools/modes.test.ts` (absence per mode per tool, one case per metacharacter class, each non-allowlisted verb, the tool consulting its own checker); 9 in `plan-mode.behavior.test.ts` including the byte-identical working tree; and `remote-session.pass-through.test.ts`, which reads the `HarnessEvent` union out of `types.ts` so the *next* new event type cannot be forgotten either.

### Answered while building

- **Q-03 → the user says it.** Switching `plan` → `agent` does not auto-inject the plan. The directive tells the model to end by summarizing, and the live session confirmed the model itself says "re-run this in Agent mode and I can create it" — so the handover is legible without the surprise of a turn the user did not ask for.
- **The plan is panel state, not transcript state.** `harness.plan` is deliberately *not* reduced into the transcript; reducing it would append one message per revision and leave the reader hunting for the current one. `harness.mode_changed` *is* reduced, as a one-line marker, because otherwise the tools the agent held at any point in a scrollback are unknowable.

## Open questions

| # | Question |
|---|---------|
| Q-01 | Should `plan` mode be allowed to write **inside `ORCHESTRA_SCRATCH_DIR`** so an agent can draft a long plan to a file? It is not the repo, so nothing a user cares about is modified, but it means "plan mode cannot write" needs a qualifier. |
| Q-02 | Does an autonomous (non-session) job ever run in `plan` mode — a "propose only" job that produces a plan and stops? Attractive with [limits-and-concurrency.md](../limits-and-concurrency.md)'s propose-vs-auto-run, but out of scope here. |
| Q-03 | Should switching `plan` → `agent` auto-inject the plan as a follow-up ("execute the plan above"), or leave the user to say it? Auto-injection is the obvious flow and also the one that surprises people. |

## Related docs

- [acp-harness.md](acp-harness.md) — external agents enforcing the same modes via `session/request_permission`
- [harness-selection.md](harness-selection.md) — persisting and plumbing the mode
- [agent-definitions.md](agent-definitions.md) — the `setSystemPrompt` precedent this follows
- [../roles.md](../roles.md) — the Reviewer follow-up
