# Agent Harness — `@orchestra/harness`

> Session runtime shared by the cloud Worker and local CLI. The inner model loop lives in `@orchestra/agent`; harness owns multi-turn policy, deliverables, and adapter boundaries.

## Package

| Field | Value |
|-------|-------|
| Path | `src/Orchestra.Harness/` |
| Name | `@orchestra/harness` |
| Depends on | `@orchestra/agent` |
| Consumers | `Orchestra.Worker`, `@orchestra/agent-client` (`LocalSession`) |

## Responsibility split

| Layer | Package | Owns |
|-------|---------|------|
| Core | `@orchestra/agent` | `createSession`, tools, Foundry, `AgentEvent` |
| Harness | `@orchestra/harness` | `AgentHarness.run()`, modes, deliverables, prompt directives |
| Client | `@orchestra/agent-client` | `createLocalSession` / `createRemoteSession`, event-reducer |
| Worker adapter | `Orchestra.Worker` | Service Bus sink, git handoff, bootstrap, env config |

**Import rule:** Worker imports `@orchestra/harness` only (plus its own SB/git modules). UI shells import `@orchestra/agent-client` only.

## Modes

| Mode | Where | Behavior |
|------|-------|----------|
| `interactive` | Local TUI, `orca agent run` (default) | Wait for user follow-ups; no auto-continue nudges |
| `autonomous` | Cloud Worker (default), `orca agent run --autonomous` | Auto-continue when deliverables incomplete; idle exit on clean completion |

The loop is identical — only `HarnessConfig.mode` and adapter wiring differ.

> **Note (2026-08-05):** this is the *follow-up* axis — who supplies the next turn. A second, orthogonal axis is proposed in [openspecs/agent-modes.md](openspecs/agent-modes.md): `AgentMode = agent | plan | ask`, which controls *which tools the agent has*. The two do not merge (ADR-20 decision 3). A proposed second harness kind — an external CLI driven over the Agent Client Protocol — is specified in [openspecs/acp-harness.md](openspecs/acp-harness.md); it would make `AgentHarness` one implementation of a `SessionRuntime` interface rather than the only runtime. Neither is implemented.

## `AgentHarness`

Entry point: `AgentHarness` in `src/agent-harness.ts`.

```typescript
const harness = new AgentHarness(config, {
  followUp,   // FollowUpSource
  sink,       // HarnessSink
  callbacks,  // onLog, onError, onAgentEnd, …
});
await harness.run(); // returns exit code
await harness.abort();
```

### Turn loop (summary)

1. Build initial prompt via `buildPrompt(cfg, …)` (directives differ for sandbox vs local).
2. `runTurn()` — `session.prompt()` with per-turn timeout and rate-limit accounting.
3. Classify outcome (`classifyTurnOutcome`) — detect `[[[ORCHESTRA:NEEDS_HUMAN]]]`.
4. In `autonomous` mode, `shouldAutoContinuePrompt` may enqueue a nudge.
5. `FollowUpSource.next()` — TUI queue (local) or Service Bus steer/follow_up (Worker).
6. Repeat until idle timeout, max turns, abort, or clean completion.

### Modules (ported from Worker)

| Module | Role |
|--------|------|
| `turn-outcome.ts` | NEEDS_HUMAN detection, assistant text extraction |
| `deliverables.ts` | Auto-continue heuristics, scratch-path checks |
| `follow-up-queue.ts` | `QueueFollowUpSource` for in-process follow-ups |
| `prompt-directives.ts` | User-prompt blocks (cwd, scratch, orca CLI, autonomous) |
| `system-prompt.ts` | Model system prompt (`worker` vs `local-tui` profiles) |
| `continue-prompt.ts` | `/continue` continuation prompt builder |
| `stream-throttle.ts` | Batched `message_update` / tool flush for SB |

## Adapter interfaces

### `FollowUpSource`

```typescript
interface FollowUpSource {
  next(signal: AbortSignal): Promise<string | null>;
}
```

| Implementation | Consumer |
|----------------|----------|
| `QueueFollowUpSource` | `LocalSession`, TUI |
| `SbFollowUpSource` | Worker (Service Bus `follow_up` / `steer`) |

### `HarnessSink`

```typescript
interface HarnessSink {
  emit(event: HarnessEvent): void | Promise<void>;
}
```

| Implementation | Consumer |
|----------------|----------|
| `InProcessHarnessSink` | `LocalSession` (in-memory subscribers) |
| `SbHarnessSink` | Worker (Service Bus → Processor → SQL → web SSE) |

`HarnessEvent` is a superset of `AgentEvent` with harness lifecycle events (`turn_start`, `turn_end`, `agent_end`, rate-limit retries).

## What stays in Worker (not harness)

- Git clone, branch, auto-commit/push (`git-handoff.ts`) — **push at `agent_end` before shutdown validate** (durability; see [sandbox-validation-architecture.md](sandbox-validation-architecture.md))
- Service Bus connection and command subscription
- Bootstrap / entrypoint (`bootstrap/`) — clone, **`orca pipeline provision`** via `bootstrapToolchain()` into `ORCHESTRA_SCRATCH_DIR/tools` (no validate gate before the agent's first turn)
- Pre-push validation (`runPrePushValidation`) and in-session fix injection (`ValidatingFollowUpSource`)
- `WORKER_TIMEOUT_MS` hard cap
- `toHarnessConfig()` — maps env vars to `HarnessConfig`

Worker sessions **do not** instruct the agent to run `orca pipeline validate` — validation is deterministic platform work (see `validation-directive.ts` worker profile).

## Configuration

`HarnessConfig` (`types.ts`) includes:

- `mode`: `interactive` | `autonomous`
- `cwd`, `scratchDir`, `prompt`, `model`
- `promptTimeoutMs`, `idleTimeoutMs`, `maxFollowUps`
- `orcaAvailable` — include orca CLI directives when true
- Rate-limit retry settings

Worker sets autonomous defaults via `ORCHESTRA_AUTONOMOUS` and existing timeout env vars.

### Step-limit auto-continue (autonomous)

When a turn exhausts `maxSteps` (default **80**; **160** for `continued-from:*` jobs), `@orchestra/agent` emits `agent_end` with `hitStepLimit: true`. In autonomous mode the harness:

1. Does **not** escalate to `WaitingHuman` (unless the agent emitted `NEEDS_HUMAN`)
2. Injects a `harness.auto_continue` follow-up (`reason: step_limit`) steering write/edit tools
3. Retries up to `stepLimitContinueMax` times (default **3**) before idle exit

Interactive sessions are unchanged — the user can send a follow-up manually.

## Testing

```bash
cd src/Orchestra.Harness && bun test
```

Covers turn-outcome, deliverables heuristics, and mode-gated auto-continue.

## Related docs

- [agent-clients.md](agent-clients.md) — `LocalSession` wraps this harness
- [agent-tui.md](agent-tui.md) — interactive CLI shell
- [archive/worker-sdk.md](archive/worker-sdk.md) — original Worker design (historical)
