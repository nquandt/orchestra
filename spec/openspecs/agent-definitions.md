# OpenSpec: Agent Definitions — model + prompt as a named, file-defined unit

**Status:** Implemented (v1, local/repo scope) — 2026-07-18. Server-owned agent definitions and the `roles.md` follow-up (see [Relationship to roles.md](#relationship-to-rolesmd)) are not done — explicitly out of scope for this pass.
**Owner:** Agent harness / TUI
**Date:** 2026-07-18

## Summary

Today the TUI's `/model` command switches only the model deployment (`slash-model.md`); the system prompt is fixed per profile (`resolveSystemPrompt` in `system-prompt.ts`, `worker` vs `local-tui`). This proposes **agent definitions**: a named bundle of `{ model, systemPrompt }` (no tool restrictions — we have too few tools for that to matter yet) defined as Markdown files with YAML frontmatter, discoverable at user and repo scope, and selectable from the same picker `/model` already exposes.

Model and prompt are bound together, not independently swappable — a "worker" agent should always run a small/fast model, an "architect" should always run a strong reasoning model, and mixing a strong prompt with a weak model (or vice versa) isn't a configuration anyone wants. So there is one selection surface, not two.

## Problem

- `resolveWorkerSystemPrompt` / `resolveLocalTuiSystemPrompt` hardcode the system prompt per session profile. There's no way for a user or repo to define "an agent" — a reusable persona with its own model + prompt — and switch to it mid-session.
- `roles.md` already defines a superficially similar `Role` interface (`systemPrompt`, `modelPreference`, `allowedActions`, `skills`) but that's a **server-side task-graph construct** (PO/Architect/Engineer/Reviewer scheduling roles, enforced via the task API) — not implemented, and not something a local TUI user picks interactively. This spec's decision (see [Relationship to roles.md](#relationship-to-rolesmd)) is that agent definitions **subsume** roles rather than living alongside them as a separate concept.

## Goals

- An **agent definition** = `{ model, systemPrompt }`, authored as Markdown + YAML frontmatter, one file per agent.
- `/model` rolls agent definitions directly into its existing picker — no separate `/agent` command. Selecting an agent definition sets both the model and the system prompt together, atomically.
- The existing `--model` CLI/session-start flag accepts an agent-definition `id` as well as a raw deployment id — one flag, one namespace, no separate `--agent` flag. `orca agent tui --model architect` works the same shape as `orca agent tui --model gpt-5-high`.
- Two discovery scopes:
  - **User-level** — `~/.orchestra/agents/*.md` (parallel to a future `~/.orchestra/` config root; mirrors how `~/.claude/agents/` works for this harness itself).
  - **Repo-level** — `.orchestra/agents/*.md` in the working directory, checked into the repo so a team shares agent defs.
- Repo-level definitions override user-level definitions of the same `id` (repo intent wins over personal defaults, matching the existing `AGENTS.md` overlay precedent in `system-prompt.ts`).
- No tool allow/deny-listing in v1 — explicitly deferred (see Non-goals). Every agent gets the same tool surface the session already has.

## Non-goals

- Tool restriction / allowlisting per agent. We have a handful of tools (read, grep, glob, bash, edit, write); scoping them per agent isn't worth the complexity yet. Revisit if the tool surface grows.
- Migrating `roles.md`'s task-graph scheduling machinery (`allowedActions`, approval/rejection state machine, team templates) in this spec. Roles' *identity* (systemPrompt + model) collapses into agent definitions (see [Relationship to roles.md](#relationship-to-rolesmd)); the scheduling/enforcement layer built on top is a separate, later change to `roles.md` itself.
- A `.agents/` cross-tool standard directory. No such standard currently exists publicly (checked as of this spec); revisit if one emerges. We follow the convention this harness itself already uses for its own subagents (`.claude/agents/*.md`, YAML frontmatter) rather than inventing a new shape.
- Auto-selecting an agent definition based on task content — selection is always explicit (`/model` picker or session start flag).

## File format

```markdown
---
id: architect
name: Architect
model: gpt-5-high        # deployment id, same namespace /model already uses
description: Strong reasoning model for design and planning tasks.
# overridePrompt: true   # optional — replace the profile system prompt instead of appending (default: false)
---

You are Orchestra's coding agent operating as an Architect. Favor design
review, interface contracts, and risk analysis over immediate implementation.
When a task is clearly a straightforward, well-scoped edit, say so and
recommend switching to a worker agent rather than doing it yourself.
```

- `id` — stable identifier, used in `/model <id>` / `--model <id>` and stored in session state. Must be unique within combined scope (repo wins on collision, per Goals).
- `name` — display label for the picker.
- `model` — a deployment id from the same set `/model` currently accepts (`slash-model.md`). No new model-resolution logic — this is a lookup, not a new provider path. Not validated at load time — see [`/model` picker changes](#model-picker-changes).
- `description` — one-line picker subtitle.
- `overridePrompt` (optional, default `false`) — when `true`, the body **replaces** the profile system prompt (`INTERACTIVE_DIRECTIVE`/`WORKER_DIRECTIVE` + AGENTS.md) instead of appending after it. Default is append: the agent body is appended after the existing profile directives, so the TUI's own operational guidance (slash-command handling, multi-turn continuation rules) survives unless a definition explicitly opts out.
- Body — the agent's system prompt text, appended to (or replacing, per `overridePrompt`) the resolved profile prompt.

## Discovery & precedence

1. Load `.orchestra/agents/*.md` from repo cwd (if present).
2. Load `~/.orchestra/agents/*.md` from user home (if present).
3. Merge by `id`; repo entries shadow user entries with the same `id`.
4. Malformed frontmatter (missing `id`/`model` field entirely, unparsable YAML) → skip the file, surface a TUI warning at session start (do not crash session startup). This is a structural check only — whether `model` names a real deployment is *not* checked here (see [`/model` picker changes](#model-picker-changes) — validated at selection time instead).

This mirrors `appendAgentsMd`'s existing repo-overlay pattern in `system-prompt.ts` — file presence is optional, absence is silent, repo content is layered onto/over baseline behavior.

## `/model` picker changes

- Picker entries become a union: raw deployments (existing behavior, unlabeled/"model" section) + agent definitions (labeled with `name` + `description`, grouped separately, e.g. under an "Agents" heading).
- Selecting a raw deployment: unchanged today's behavior — model changes, system prompt stays whatever it was.
- Selecting an agent definition: resolved and validated **at selection time**, not at load/list time (`model` field is looked up against the live deployment set only when actually chosen). Sets `session.setModel(agentDef.model)` **and** applies the agent's prompt (append or override per `overridePrompt`), atomically, then shows `Switched to <name> (<model>)`.
- `--model <id>` at session start: same resolution path. If `id` matches neither a known deployment nor an agent definition, or an agent definition's `model` field doesn't resolve, the session start fails fast with an error naming the bad value (no silent fallback to a default model) — the fix is to correct the flag or the agent-definition file and retry. This keeps model selection failures visible rather than quietly running the wrong model.
- `/model` with no args: existing usage text, extended to mention agent definitions are listed too.

## Relationship to roles.md

Decision: **agent definitions replace `Role`'s identity fields.** `roles.md`'s `Role.systemPrompt` and `Role.modelPreference` are exactly this spec's `{ model, systemPrompt }` — no reason to maintain two file formats for the same concept. Going forward:

- The built-in roles (Product Owner, Architect, Engineer, Reviewer, Integrator) become **server-defined agent definitions** — same file format as user/repo scopes, but shipped/owned by the platform rather than authored by a user, and loaded from a server-side location instead of `~/.orchestra` or `.orchestra`.
- A task's `roleId` becomes (or resolves to) an agent-definition `id`. When the scheduler picks up a task, it injects the referenced agent definition's `{ model, systemPrompt }` into the worker session — this replaces the current "loads the role's system prompt ... into the agent session" step in `roles.md`'s assignment flow.
- `Role.allowedActions` (task-graph permissions: `create_task`, `approve_task`, etc.) is **not** part of an agent definition — that stays a `roles.md`-side concept layered on top of (keyed by) the same `id`, since it's about task-graph enforcement, not persona/model selection.
- `Role.skills` and `Role.tools` are out of scope here too (see Non-goals); if/when those get built they'd similarly layer onto the agent-definition `id` rather than living in the file itself.

This means `roles.md` needs a follow-up edit once this spec lands: drop `systemPrompt`/`modelPreference` from its `Role` interface and replace them with an agent-definition reference, keeping only the task-graph-specific fields (`allowedActions`, and later `skills`/`tools` if added). Left for a separate change — not done as part of this spec.

## Requirements — implementation

1. ✅ `agent-definitions.ts` (`src/Orchestra.Harness/src/agent-definitions.ts`) — frontmatter parser (hand-rolled scalar parser, not a full YAML dep) + `loadAgentDefinitions(cwd, home)` discovery/merge + `resolveAgentDefinition` + `applyAgentDefinitionPrompt`. Structural validation only (missing `id`/`model`/body, unparsable frontmatter block) — `model` field validity is checked at selection time, not here.
2. ✅ `AgentSession` (`@orchestra/agent`, `session.ts`) gained `setSystemPrompt(text)` alongside the existing `setModel(model)` — `LoopState.systemPrompt` is read fresh per turn, so this is a plain mutator, no new plumbing needed in `loop.ts`.
3. ✅ `AgentHarness` (`agent-harness.ts`):
   - `baseSystemPrompt` is captured once at session start (`resolveSystemPrompt(...)`, unchanged profile logic).
   - `resolveModelOrAgent(idOrAgentId)` — checks agent definitions first (via `resolveAgentDefinition`), then raw deployments; throws a "no fallback" error naming the bad id/model if neither resolves. Used both by startup resolution (`cfg.requestedModel`) and by `setModel()`.
   - `setModel(idOrAgentId)` now also calls `session.setSystemPrompt(...)` — `applyAgentDefinitionPrompt(baseSystemPrompt, agentDef)` for an agent id, or back to `baseSystemPrompt` for a raw deployment id (switching away from an agent definition drops its prompt).
   - `listAgentDefinitions()` exposes the loaded set (cached per harness instance) for pickers.
4. ✅ `RunnableSession` (`@orchestra/agent-client`, `local-session.ts`) gained `listAgentDefinitions()`, delegating to the harness.
5. ✅ TUI (`tui-commands.ts`): `/model <id>` unchanged in shape — `id` is resolved through the same `session.setModel()` call, which now understands agent ids. `/models` lists both deployments and agent definitions (`Models: ... · Agents: id (model), ...`). Usage text for bare `/model` mentions both.
6. ✅ Tests: `agent-definitions.test.ts` (parsing, discovery/precedence, malformed-file handling, append/override prompt composition), `agent-definitions-harness.test.ts` (end-to-end through `AgentHarness` — agent-id switch changes model + prompt, unknown id/agent hard-fails, bad `model` reference in an agent file hard-fails at startup with no fallback, malformed file is skipped not fatal), and additions to `slash-model.behavior.test.ts` (agent id through `/model`, `/models` listing both).
7. Not done (deferred, see status line): server-owned/platform-scope agent definitions, and the `roles.md` follow-up (`Role` dropping `systemPrompt`/`modelPreference` in favor of an agent-definition reference). `roles.md` itself was intentionally left untouched.

## Open Questions

| # | Question |
|---|---------|
| Q-01 | Exact server-side storage location/format for the built-in role agent definitions (platform-owned scope, third tier alongside user/repo) — same `.md`+frontmatter files in a platform config path, or a DB-backed equivalent? Not resolved; deferred to the `roles.md` follow-up change. |
