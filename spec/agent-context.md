# Agent Context Management

> Rolling memory, prompt budgeting, and continuation policy so local sessions and cloud jobs survive long runs without hard-stopping at model context limits.

**Status:** Implemented (phase 1)  
**Source session:** `~/.orca/sessions/20260707T012447-b7df02` (2026-07-06)  
**Owner:** `@orchestra/agent` (+ harness/worker consumers)

---

## Problem

Orchestra agent sessions currently send the **entire** conversation history to the model on every turn. As runs grow — multi-turn TUI sessions, autonomous cloud jobs, large tool outputs (file reads, grep, bash logs) — prompt size grows without bound until the provider rejects the request or truncates unpredictably.

Neither local `orca agent` nor cloud Worker jobs should **stop mid-run** because they hit a context ceiling. We need explicit **context engineering**: what goes into each model request, how prior state is compressed, and how to continue when the provider signals pressure.

## Goals

- Long-running sessions (local + cloud) continue instead of failing when approaching context limits.
- Preserve decisions, constraints, and task progress across compression — the agent should not "forget" what it was doing.
- Phase 1 follows a **pi.dev-like** approach: rolling structured summary + keep recent turns verbatim.
- Summarization uses the **active model** (no separate summarizer deployment in v1; user preference/config later).
- Implementation lives primarily in `@orchestra/agent` so Worker and local harness share the same behavior.

## Non-goals (phase 1)

- Embeddings / RAG over job events or session archives.
- User-configurable summarizer model or per-category token budgets.
- Plugin system for custom context strategies (long-term direction only).
- Changing how transcripts are displayed in the TUI or web UI beyond new harness events.
- Token-perfect budgeting (approximate heuristics are acceptable initially).

---

## Current behavior

### Agent loop (`@orchestra/agent`)

In `src/Orchestra.Agent/src/loop.ts`, each `prompt()` / `steer()` call:

1. Appends the user message to `state.history`.
2. Calls `state.client.streamTurn(model, systemPrompt, state.history, tools, …)` — **full history, every time**.
3. Appends assistant messages and raw tool-result strings to `state.history`.

There is no truncation, summarization, or token budgeting at this boundary.

### Tool outputs

Tool results are stored as `{ role: "toolResult", content: string }` and re-sent verbatim on subsequent turns. Large `read`, `grep`, or `bash` output permanently inflates the prompt.

### Provider metadata (unused for budgeting)

`FoundryClient` (`src/Orchestra.Agent/src/provider/foundry.ts`) resolves per-model `contextWindow` and `maxTokens`, and assistant messages can return `stopReason: "length"`. Today these are only used for completion token params — not to cap or compose the prompt.

### Harness / Worker path

`AgentHarness` (`@orchestra/harness`) calls `session.prompt()` per turn. It does not manage context; it inherits whatever `@orchestra/agent` sends. Cloud jobs and local TUI sessions therefore share the same unbounded-history failure mode.

### Persistence

Local sessions persist full event streams under `~/.orca/sessions/<id>/` (`events.jsonl`, `transcript.json`). Cloud jobs persist harness events to SQL via Service Bus. This archived state is available for **future** retrieval-based context but is not used in phase 1.

---

## Design overview

```mermaid
flowchart TD
  subgraph turn [Each model call in runTurn]
    H[state.history full archive]
    C[composeContext]
    M[memory.summary]
    P[composed prompt messages]
    API[Foundry streamTurn]
    H --> C
    M --> C
    C --> P
    P --> API
  end
  API -->|stopReason length or over threshold| S[summarize with active model]
  S --> M
  S -->|replace old history| H
  API -->|success| H
```

**Principle:** `state.history` remains the **full archive** for events/transcripts. The model only sees a **composed view** produced immediately before each `streamTurn` call.

---

## Phase 1: Pi-like rolling memory

Inspired by [pi.dev](https://pi.dev) context handling:

1. Maintain a **rolling memory summary** (structured text) alongside full history.
2. Before each model call, **compose** the prompt from: system prompt + memory summary + recent messages.
3. When history grows past a threshold — or the provider returns `stopReason === "length"` — **compress** older segments into an updated summary using the active model.
4. **Retry** the in-flight turn after compression instead of ending the session/job.

### LoopState extension

Add to `LoopState` in `loop.ts`:

```typescript
interface SessionMemory {
  /** Structured rolling summary of prior context. */
  summary: string;
  /** Turn index when summary was last updated (for observability). */
  updatedAtTurn?: number;
}
```

`memory` is updated in place; it is **not** duplicated into every composed prompt as a growing list of summary messages.

### Summary template

The summarizer prompt should produce a stable, sectioned summary the model can incrementally update:

```
Goal:
Current plan:
Decisions made:
Files / components touched:
Outstanding questions:
Constraints discovered:
```

Plain-text sections are fine for v1; JSON encoding is optional later.

### Context composition

New module (proposed): `src/Orchestra.Agent/src/context/compose.ts`

```typescript
function composeContext(input: {
  systemPrompt: string;
  memory: SessionMemory;
  history: Message[];
  model: ModelInfo;
  options?: ComposeOptions;
}): Message[];
```

**Composed message order:**

| Segment | Content |
|---------|---------|
| System | `systemPrompt` (unchanged; harness builds this) |
| Memory | Single synthetic user or system message: `## Session memory\n${memory.summary}` (exact role TBD — must work with Foundry wire format) |
| Recent history | Last *N* messages from `history`, subject to tool-output policy (below) |

`history` in `LoopState` is never truncated for event emission; composition is read-only for the provider call.

### Compression triggers (v1 heuristics)

No token counting required initially:

| Trigger | Action |
|---------|--------|
| `history.length > COMPOSE_THRESHOLD` (default **30** messages) | Summarize older messages into `memory`, then compose with recent tail |
| `assistant.stopReason === "length"` | Summarize, compose, **retry current step** (up to `MAX_CONTEXT_RETRIES`, default **2**) |
| Provider error indicating context / input too long | Same as `length` path |

Future: use `model.contextWindow` with a cheap token estimator (chars/4 or provider usage headers) to trigger earlier.

### Tool output policy

**Default (recommended):** keep the **most recent tool result verbatim**; summarize or drop older tool outputs when compressing.

| Option | Behavior |
|--------|----------|
| **A (default)** | Recent tail includes latest `toolResult` verbatim; older tool results folded into summary |
| B | Summarize all tool outputs except optionally the last one |

Session decision pending explicit confirmation; implement **A** unless overridden.

### Summarization call

- Uses the **same** `FoundryClient` and **active** `ModelInfo` as the main turn.
- One-shot non-streaming completion (or minimal stream) with a dedicated system/user prompt: "Update the session memory given the messages below."
- Input to summarizer: current `memory.summary` + messages being dropped from the composed view.
- Output replaces `memory.summary` (merge/update, not blind append).

Config hook (future): `summarizerModel` on `CreateSessionOptions` — not implemented in v1.

### Continuation on pressure

When `stopReason === "length"` mid-turn:

1. Run compression (update memory, do not clear in-flight user prompt).
2. Re-compose context.
3. Retry `streamTurn` for the **same step** (same tool-calling loop iteration).
4. Emit a new agent event (see Observability) so UIs know compression occurred.
5. If retries exhausted, surface error via existing `agent_end` / harness error path — but ordinary long jobs should not reach this.

Jobs must not transition to `Failed` solely because of context pressure if compression + retry succeeds.

---

## Layer responsibilities

| Layer | Package | Phase 1 role |
|-------|---------|--------------|
| Context compose + memory + summarize | `@orchestra/agent` | **Owns** all context engineering |
| Turn loop, auto-continue, deliverables | `@orchestra/harness` | Unchanged; benefits automatically |
| Transcript / events | `@orchestra/agent-client`, Worker SB sink | Persist new events; no compose logic |
| Job lifecycle | Processor / API | No change in v1 |

**Import rule:** Context logic stays in `@orchestra/agent`. Harness and Worker must not duplicate truncation.

---

## Observability

Emit new `AgentEvent` variants (names tentative):

| Event | When |
|-------|------|
| `context_compose` | Each turn: composed message count, threshold used |
| `context_compress_start` | Summarization begins |
| `context_compress_end` | New summary length, messages folded |
| `context_retry` | Retry after `length` or provider context error |

Map to `HarnessEvent` in harness so cloud SSE and `events.jsonl` include compression. Optionally log one line to `session.log` for local debugging.

Do **not** store full pre/post composed prompts in SQL by default (size); store metadata only.

---

## Long-term direction (out of scope for phase 1)

1. **Retrieval-based context** — query persisted `JobEvent` / session `events.jsonl` for relevant chunks instead of linear history.
2. **Token-accurate budgeting** — per-category caps (system, tools, history) using provider token counts.
3. **Tool-based rehydration** — model requests specific artifacts ("show last 200 lines of X") instead of inline blobs.
4. **Plugins** — swappable `ContextStrategy` implementations (pi-style, RAG, custom enterprise memory).
5. **Separate summarizer model** — cheaper/faster rolling compression via config.

---

## Implementation plan

### Step 1 — Core (`@orchestra/agent`)

1. `src/context/compose.ts` — `composeContext`, thresholds, tool-output tail policy.
2. `src/context/summarize.ts` — active-model summarization prompt + `updateMemory`.
3. `src/context/types.ts` — `SessionMemory`, `ComposeOptions`.
4. `loop.ts` — wire compose before `streamTurn`; compression triggers; retry on `length`.
5. `session.ts` — initialize `memory` on `createSession`.
6. `events.ts` — new context events.
7. Unit tests: compose tail behavior, threshold trigger, retry policy (mock client).

### Step 2 — Harness passthrough

1. Forward new `AgentEvent` types as `HarnessEvent` if not already generic.
2. Tests: ensure autonomous multi-turn still auto-continues after compression.

### Step 3 — Validation

1. Local: `orca agent run --autonomous --max-turns 20` with a prompt that forces many tool calls.
2. Cloud: long Worker job with repeated reads/greps; confirm job completes or `NEEDS_HUMAN` — not context crash.

---

## Acceptance criteria

- [ ] After 30+ messages, the provider request uses composed context (memory + recent tail), not full history.
- [ ] `stopReason === "length"` triggers summarization and at least one retry; session continues on success.
- [ ] Full `state.history` remains available for transcript/event consumers (composition does not delete archive).
- [ ] Local TUI and cloud Worker behave identically (same `@orchestra/agent` loop).
- [ ] Summarization uses the active deployment/model, not a hard-coded secondary model.
- [ ] Context compression emits structured events visible in `events.jsonl` / job event stream.
- [ ] Latest tool result remains verbatim in composed context (Option A).

---

## Continuous tasks on small models

Small models fail multi-turn work when **steering signal is weak**, not only when the context window is full. Orchestra addresses this at three layers:

### 1. Structured memory layout (`composeContext`)

Each model call can include:

| Block | Source | Purpose |
|-------|--------|---------|
| `## Session goal` | First user prompt of the session | Stable north star across follow-ups |
| `## This turn` | Latest user message | Immediate steer (may be vague: "continue") |
| `## What happened so far` | Rolling summary | Compressed tool/exploration history |

**Implication:** Vague follow-ups replace `## This turn` with little information. The model must lean on **session goal + summary** — but small models often ignore those and free-associate from `AGENTS.md` instead.

### 2. TUI `/continue` command (`buildContinuePrompt`)

When the user wants to resume work after a partial turn, use **`/continue`** in the TUI. The handler builds an explicit continuation prompt (session goal + outstanding work from the prior assistant reply) and submits it as the user message — the same text is persisted to `events.jsonl` and sent to the model.

Plain chat input like `continue` or `yes` is **not** auto-expanded. The TUI shows a notice directing users to `/continue`.

Implementation: `src/Orchestra.Harness/src/continue-prompt.ts`, wired in `src/Orchestra.Cli/src/agent-tui/tui-commands.ts`.

**User tip:** Even with `/continue`, specific follow-ups work better:

```
Continue: wire App.tsx to SlashCommandRegistry and add tests
```

### 3. System prompt guardrails (local TUI only)

Interactive system prompt (`resolveLocalTuiSystemPrompt`) tells the model:

- Slash commands are **TUI-handled** — do not implement them in agent turns
- Use `/continue` or a specific follow-up to resume work
- Do not explore unrelated repo areas unless explicitly asked

Cloud worker sessions use `resolveWorkerSystemPrompt` (no TUI slash-command block). Sandbox directives remain in user prompts via `buildPrompt()`.

### Session memory persistence (resume)

Rolling `SessionMemory` is snapshotted at each turn end (`memory_snapshot` agent event → `agent.memory_snapshot` harness event) and written to `~/.orca/sessions/<id>/memory.json`. `/reload` restores history **and** memory so compression state survives restarts.

### Practical playbook

| Situation | What to do |
|-----------|------------|
| Starting a multi-step task | One clear initial prompt with file paths + done criteria |
| Continuing after a good turn | `/continue` or a specific next step (not plain "continue") |
| Model derailed to unrelated code | `/reload` or new session; restate goal with scope boundary ("TUI only, not CLI/C#") |
| Long exploration, no edits | Say: "Stop exploring — implement now in `path/to/file`" |
| Context bar high in TUI | Normal; compression folds old tool output into summary |

### What context management does *not* fix

- **Scope confusion** in the initial prompt (e.g. spec example mentions `orca job list` but task is TUI `/new`) — be explicit in turn 1
- **Duplicate streaming** in TUI — cosmetic; does not affect model input
- **Model capability floor** — steering reduces derailment; it does not replace a model that cannot complete the edit

---

## Open questions

| # | Question | Default / notes |
|---|----------|-----------------|
| CQ-01 | Synthetic memory message role for Foundry wire format (`user` vs `system` vs assistant prefix)? | Spike against Anthropic + OpenAI routes in `foundry.ts` |
| CQ-02 | Confirm Option A for tool outputs? | **A** unless user chooses B |
| CQ-03 | `COMPOSE_THRESHOLD` of 30 messages — tune per model? | Single constant for v1 |
| CQ-04 | Should compressed history be persisted to `transcript.json` / job DB for resume? | **Yes (local)** — `memory.json` + `agent.memory_snapshot` events; cloud phase 2 |
| CQ-05 | Cap summarizer input size when folding very large histories? | Truncate oldest dropped messages for summarizer input |

---

## Related docs

- [agent-harness.md](agent-harness.md) — turn loop, modes, Worker adapter
- [agent-tui.md](agent-tui.md) — session logs under `~/.orca/sessions/`
- [events-and-git.md](events-and-git.md) — cloud event persistence
- [spikes/s05-snapshot-resume.md](spikes/s05-snapshot-resume.md) — future pause/resume (orthogonal; memory persistence may intersect)
