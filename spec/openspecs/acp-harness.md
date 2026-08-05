# OpenSpec: ACP harness — bring your own agent CLI

**Status:** 🟢 Phases 1–2 delivered — 2026-08-05. **ACP is the default path for worker sandboxes.** In-process remains the local TUI's default and the parity reference. opencode/Copilot are phase 3 and unbuilt.

> ## Phase 2 (2026-08-05): ACP became the default, and what that cost
>
> Phase 1 shipped `orca-acp` as opt-in and said flipping the default was "a separate decision with
> its own evidence". Gathering that evidence found **five gaps, one of them serious**, all invisible
> to the phase-1 gate.
>
> **The serious one: an `orca-acp` session ran with an empty system prompt.** `AgentHarness`
> composes it — worker profile, `AGENTS.md`, validation directive, agent definition, mode directive
> — and `AcpTurnExecutor` discarded it. The gate could not see it because *both* sides run
> `ScriptedProvider`, which ignores the prompt, so the event streams matched perfectly while the
> agent ran with no instructions at all. Fixed, and `ScriptedProvider` now records the prompt it was
> handed so a test asserts it crossed the boundary.
>
> The other four: token usage never crossed, so **every ACP session reported zero spend** — a
> governance control failing open, and disqualifying for a default; the context-usage indicator
> disappeared; `setModel` was a no-op; and session resume dropped history entirely.
>
> ### What the protocol already had, and what it did not
>
> Checking `schema/v1/schema.json` rather than inferring paid off twice more:
>
> - **Model switching is standard** — `session/set_config_option` against a `SessionConfigSelect`.
>   No extension needed, and a generic ACP client driving our agent gets the picker for free.
> - **`usage_update` carries `{used, size, cost}`** — context window *and* money. It restores the
>   context indicator, so `context_compose` is no longer an in-process-only divergence.
>
> **Resume is where ACP and Orchestra genuinely disagree.** `session/load` and `session/resume` both
> hand the agent a `sessionId` and expect *it* to replay the conversation it persisted. Orchestra
> owns session state in `JobEvents` and resumes into a **fresh sandbox** with nothing to load, so
> the history has to travel client → agent and the protocol has no field for it. The same is true of
> the composed system prompt. Both now ride `_meta` under `orchestra.dev/session`, the protocol's
> sanctioned extension point, and degrade to today's behavior for an agent that ignores them. This
> is worth raising upstream: platform-owned session state seems like a general case, not ours alone.
>
> Also not modelled: the **input/output token split**. `usage_update` has `cost` but no breakdown,
> and `Jobs.InputTokens` is what the Processor accumulates and prices from — so the split rides
> `_meta` too. A third-party agent sending only standard fields gets context usage and cost; its
> token columns stay 0. Still open, still ADR-20's flagged consequence.
>
> ### The default, and why NULL was left alone
>
> `orca-acp` for worker sandboxes; `orca` in-process for the local TUI, where a subprocess is pure
> overhead. **No backfill, and none should ever be done:** a stored NULL means "this platform's
> default", not `orca`, which is exactly what let the default move without touching a historical
> row. A job that wants the built-in stores `orca` explicitly. `ORCHESTRA_DEFAULT_HARNESS` pins the
> old behavior without a migration if the flip misbehaves somewhere we cannot reproduce.
>
> **In-process is not deprecated and must not be deleted.** It is the reference implementation the
> parity gate diffs against; without it the gate has nothing to compare to, and both findings that
> gate produced would have shipped.
**Owner:** Agent harness / Worker
**Date:** 2026-08-05

> ## Correction: the seam is `TurnExecutor`, not `SessionRuntime`
>
> **"The seam" below is wrong and was not built.** It proposed extracting `SessionRuntime` from
> `AgentHarness`'s whole public surface (`run`, `abort`, `listModels`, …) and writing a second
> implementation of it. That is the wrong altitude.
>
> `AgentHarness` owns the **multi-turn policy** — auto-continue heuristics, deliverables checks,
> `NEEDS_HUMAN` detection, step-limit continuation, idle timeout, rate-limit retry. No ACP agent will
> ever implement any of that, so a seam at `SessionRuntime` would force every adapter to
> re-implement the harness.
>
> The seam is one layer lower, around the **single turn** — `TurnExecutor` in
> `Harness/src/types.ts`. `AgentSession` already satisfied that shape almost exactly, which is the
> signal it is the right line. `AgentHarness` keeps all of its policy and gains an injected executor;
> the default stays the in-process `createSession(...)` it built before. `AcpTurnExecutor` implements
> the same interface by driving a subprocess.
>
> The consequence is what makes the parity gate possible: the executor stands exactly where
> `AgentSession` stood, so it speaks **`AgentEvent`**, not `HarnessEvent`, and `AgentHarness`
> decorates with `turnId` and lifecycle exactly as it does today. That is why parity can be an
> equality assertion rather than a judgement. `SessionRuntime` is not needed and was not created.

## What phase 1 actually built

| | |
|---|---|
| `TurnExecutor` seam | `Harness/src/types.ts`; default `in-process-executor.ts`; `executor-factory.ts` picks from `cfg.harness` |
| ACP server | `Agent/src/acp/` — `protocol.ts`, `codec.ts`, `server.ts`; `orchestra-agent acp` |
| ACP client | `Harness/src/acp/` — `connection.ts`, `translate.ts`, `executor.ts`, `subprocess.ts` |
| Registry | `Harness/src/harness-registry.ts` (`orca`, `orca-acp`); mirrored by `Domain/Models/HarnessCatalog.cs`, kept in step by `HarnessRegistryConformanceTests` |
| Gate | `scripts/verify-acp-parity.sh` — 6 checks, green |

**The default is unchanged.** `orca` in-process is what every existing job and session gets; NULL
means `orca`. `orca-acp` is opt-in.

### Three things the published prose gets wrong

Transcribed from `schema/v1/schema.json`, not from the docs pages, after the docs' own summary
disagreed with the schema on all three. Any of them would have failed silently against a real agent:

- the session-update discriminator is **`sessionUpdate`**, not `kind`;
- stop reasons are snake_case — **`end_turn`**, not `Completed`;
- a plan entry is **`{content, priority, status}`**, not `{summary, status}`.

### The one declared divergence

`context_compose`, `context_compress_*`, `context_retry` and `agent.memory_snapshot` appear in the
in-process stream and not over ACP. They report how `@orchestra/agent` managed **its own** context
window; an ACP agent manages its own and the protocol has no update for any of it. The list is
exhaustive, lives in `parity-fixture.ts`, and `assertOnlyKnownDivergences()` checks it from both
directions — so a type that vanishes for any *other* reason fails the gate rather than passing
quietly.

### Two findings the gate produced

- **Unstreamed text cannot cross the protocol.** Over ACP a message *is* the sum of its chunks, so a
  provider that returns text without streaming it is visible in-process and absent over ACP. The
  server now chunks any unstreamed remainder at `message_end`. (`ScriptedProvider` was the offender;
  it now streams, because a fixture that returns text it never streamed is not a weaker fixture, it
  is a different one.)
- **A mode switch was announced twice.** `session/set_mode` is answered with a `current_mode_update`,
  so a switch we initiated came back to us. `AgentHarness.announce()` now dedupes.



## Summary

Orchestra runs exactly one agent: `@orchestra/agent` driven by `@orchestra/harness`, constructed by name at `src/Orchestra.Worker/src/worker.ts:89`. This proposes a **second harness kind** that runs an external agent CLI as a subprocess and speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP) to it — JSON-RPC 2.0 framed as NDJSON over stdio.

The decisive finding is that **ACP is a standard both candidate CLIs already implement** — `opencode acp` and `copilot --acp`, alongside Gemini CLI, Codex and others. So the integration to build is the protocol, not the CLI. Which binary runs becomes a registry row rather than a second integration, and the same adapter serves every ACP agent that exists later.

Dogfooding `@orchestra/agent` is deliberate and unchanged. This is additive: `orca` remains the default and the only harness that Orchestra itself is built with.

## Problem

- **No seam exists.** `AgentHarness` is a concrete class imported by name in `worker.ts:89` and `AgentClient/src/local-session.ts:236`. `agent-harness.ts:526-543` goes straight to `resolveModel`/`FoundryClient` and `buildTools()`. `Job` has a `Model` column but no harness axis.
- **The seams that *do* exist are the wrong altitude.** `ModelProvider` (`Agent/src/provider/model-provider.ts:14-24`) swaps the LLM backend *below* the agent — it cannot express "a different agent entirely". `ISandboxService` swaps the container, not what runs inside it.
- Consumers evaluating Orchestra as a platform reasonably want their own agent in it. Under the three-products framing in [roadmap.md](../roadmap.md), the work-graph platform is supposed to be able to *orchestrate any agent*; today it orchestrates exactly one.

## Goals

- An `interface SessionRuntime` extracted from `AgentHarness`'s existing public surface, with `AgentHarness` implementing it **unchanged**.
- An `AcpRuntime` implementing the same interface by driving an external CLI over ACP.
- `HarnessEvent` remains the single wire vocabulary. The adapter's entire job is ACP → `HarnessEvent`; nothing downstream of the sink learns that a different agent ran.
- **opencode proven first**, pointed at the Azure AI Foundry endpoint already configured in the sandbox. Copilot CLI follows as a registry entry.
- No new egress rule and no new credential: an ACP agent reaches the same `*.services.ai.azure.com` host with the same Foundry credential (see [security.md](../security.md#egress-policy-worker-sandboxes)).

## Non-goals

- **ACP as Orchestra's own outbound protocol.** Orchestra is the ACP *client* here. Exposing Orchestra sessions *as* an ACP agent to editors is a different (interesting) spec.
- **Per-user / per-customer API keys.** "Bring your own key" in this spec means *bring your own harness, running on the deployment's existing Foundry credential*. `Job` carries no customer key today and this spec does not add one — that belongs with [access-control.md](access-control.md)'s credential model.
- Replacing `@orchestra/agent` anywhere, or routing `orca agent tui` through ACP.
- Feature parity. An ACP agent gets no `orca` CLI directives, no deliverables heuristics, and no agent definitions unless it implements the equivalent itself.

## The seam — SUPERSEDED

**Not built. See the correction at the top of this document.** Kept because the reasoning below is
what led to the right answer one layer lower, and because deleting a rejected design hides why the
built one looks the way it does.

`AgentHarness`'s current public surface (`agent-harness.ts`) is already almost exactly the right interface:

```typescript
// Orchestra.Harness/src/types.ts
export interface SessionRuntime {
  run(): Promise<void>;                                  // agent-harness.ts:492
  abort(): Promise<void>;                                // :117
  setModel(idOrAgentId: string): Promise<string>;        // :177
  listModels(): Promise<ModelInfo[]>;                    // :125
  listAgentDefinitions(): AgentDefinition[];             // :131
  readonly assistantSummary: string;                     // :105
  readonly deliverableContext: DeliverableContext;       // :95
}
```

`AgentHarness implements SessionRuntime` with no behavioral change. The Worker gains a factory:

```typescript
// Orchestra.Harness/src/runtime-factory.ts
export function createSessionRuntime(cfg: HarnessConfig, opts: AgentHarnessOptions): SessionRuntime;
```

which returns `new AgentHarness(...)` for `cfg.harness` of `undefined` / `"orca"`, and `new AcpRuntime(...)` otherwise. This replaces the direct construction at `worker.ts:89`. `local-session.ts:236` stays on `AgentHarness` concretely — the local TUI is not in scope.

For an ACP agent, `listAgentDefinitions()` returns `[]` and `listModels()` returns the models the agent reported at `initialize`, or the configured single model if it reports none.

## Event translation

Everything downstream of `HarnessSink` — `SbHarnessSink` (`Worker/src/harness-adapter.ts:34`), the Processor, `JobEvents`, SSE, `mapJobEventToHarnessEvent` (`AgentClient/src/remote/remote-session.ts:44`), `reduceHarnessEvent` (`AgentClient/src/event-reducer.ts:12`), the web transcript — is written against `HarnessEvent`, not against `AgentHarness`. That is what makes this tractable.

| ACP | `HarnessEvent` |
|---|---|
| `session/update` → `agent_message_chunk` | `message_update` |
| `session/update` → `tool_call` | `tool_execution_start` |
| `session/update` → `tool_call_update` (running) | `tool_execution_update` |
| `session/update` → `tool_call_update` (completed/failed) | `tool_execution_end` |
| `session/update` → `plan` | `harness.plan` — see [agent-modes.md](agent-modes.md) |
| `session/update` → `current_mode_update` | `harness.mode_changed` — see [agent-modes.md](agent-modes.md) |
| `session/prompt` result | `turn_end` + `agent_end` |
| subprocess spawn / `initialize` | `harness.started` |
| subprocess exit (non-zero) | `harness.error` |

**Binding constraint: the adapter may not emit an event type the Orca harness cannot also produce.** One transcript UI has to serve both harnesses; a divergent vocabulary would fork the web. Where ACP is richer than `HarnessEvent`, the surplus is dropped, not smuggled through as a new type.

`turnId` has no ACP equivalent — the adapter owns a counter incremented per `session/prompt`, matching what `AgentHarness` already does.

### Two registration steps that are easy to miss

1. `SbHarnessSink.emit` (`Worker/src/harness-adapter.ts`) ends in `default: await this.ctx.emit(event.type, event)` — unrecognized `harness.*` events **do** pass through verbatim. Nothing to add there.
2. `mapJobEventToHarnessEvent` ends in `default: return null` (`remote-session.ts:99`). Any event type not in its pass-through case list is **silently dropped at the client** — it reaches SQL, survives replay, and never renders. Every new type must be added to that list. This is a failure that no test of the emitting side can catch.

## Permission handling

`session/request_permission` is a **client-side** method: the agent asks Orchestra before executing a tool. This is a genuine enforcement point, not a prompt-level suggestion, and it is how [agent-modes.md](agent-modes.md)'s modes are enforced for ACP agents:

- `AgentMode = agent` → auto-approve (equivalent to today's behavior).
- `AgentMode = plan` / `ask` → approve reads, **deny** writes, returning the outcome ACP defines for a rejected option.

Where the agent also exposes native modes via `availableModes`, prefer `session/set_mode` and treat permission denial as the backstop. Belt and braces is correct here: mode ids are per-agent strings we do not control, and a mode that silently does not exist would otherwise fail open.

## Model wiring — opencode against Foundry

At session start the adapter writes `opencode.json` into `ORCHESTRA_SCRATCH_DIR` declaring a custom OpenAI-compatible provider:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "model": "orchestra-foundry/<deployment>",
  "provider": {
    "orchestra-foundry": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Azure AI Foundry",
      "options": { "baseURL": "<foundry endpoint>" },
      "models": { "<deployment>": {} }
    }
  }
}
```

Credentials come from the existing resolution path — **reuse `loadFoundryConfig()`** (`Agent/src/config/foundry-config.ts`) rather than re-reading env, so the sandbox-vs-local precedence rule (`isSandboxFoundryEnv`, `foundry-config.ts:52,78`) is not duplicated and cannot drift.

Copilot CLI needs no config file, only env: `COPILOT_PROVIDER_BASE_URL`, `COPILOT_PROVIDER_TYPE=azure`, `COPILOT_PROVIDER_API_KEY`, `COPILOT_MODEL`. That asymmetry is exactly what the registry in [harness-selection.md](harness-selection.md) exists to absorb.

### The hard part: managed-identity token lifetime

This is the highest-risk item in this spec and is **unresolved** (Q-01).

`FoundryAuth` is `{ type: "api-key" } | { type: "azure-identity" }`. Under `azure-identity` — which is what ACA deployments use — `foundry-auth.ts` mints a bearer token against `https://ai.azure.com/.default` and refreshes it with a 5-minute expiry buffer. `@orchestra/agent` re-reads that token per request. **opencode reads a static key from config once.** A session outliving one token (~1h) breaks.

Three candidate resolutions, to be settled before implementation:

1. **Local token-injecting proxy** — the adapter runs a loopback HTTP proxy in the sandbox; `baseURL` points at it; it attaches a fresh bearer per request from `foundry-auth.ts`. Correct and agent-agnostic, and it makes every future ACP agent work unmodified. Most work.
2. **Rewrite config + restart the subprocess** on token refresh. Cheap, but loses the agent's in-process conversation state mid-session unless ACP session resumption covers it.
3. **Restrict ACP harnesses to `api-key` auth**, documented as a limitation. Cheapest; contradicts the managed-identity-preferred posture in `AcaSandboxService.cs:128-152` and ADR-07's reversal.

(1) is the likely answer precisely because it generalizes, but it deserves its own decision rather than being assumed here.

## Worker image

```dockerfile
RUN npm i -g opencode-ai@<pinned>
```

Node 22 and npm are already in `src/Orchestra.Worker/Dockerfile` as a base layer, for reasons the comment there spells out — bun's `node` shim ships no npm, and provisioning per session made every JS session pay a download. So this is a one-line addition, not new base-layer work.

Pin the version. An unpinned agent CLI is an unpinned change to how every session behaves, arriving on an image rebuild with no commit.

## Requirements — implementation

- [x] 1. ~~`SessionRuntime`~~ **`TurnExecutor`** in `Harness/src/types.ts` (see the correction); `inProcessTurnExecutor` default; `createTurnExecutor()` factory. `worker.ts` needed **no change** — the factory is the harness's default and reads `cfg.harness`.
- [x] 2. `HarnessConfig.harness?: string` plumbed from `ORCHESTRA_HARNESS` (see [harness-selection.md](harness-selection.md)).
- [x] 3. `Harness/src/acp/` — JSON-RPC/NDJSON stdio codec, `initialize`/`session/new`/`session/prompt` client, subprocess lifecycle (spawn, abort, exit → in-flight requests rejected → turn error).
- [x] 4. `Harness/src/acp/translate.ts` — `SessionUpdate` → **`AgentEvent`** (not `HarnessEvent` — see the correction), with the "no new event types" constraint asserted by `assertOnlyKnownDivergences()`.
- [ ] 5. `session/set_mode` — **done**, both sides. `session/request_permission` — **deliberately not built**: our agent is gated at tool construction, which is stronger, and the permission path belongs with opencode.
- [ ] 6. opencode provider config writer; Q-01. **Phase 3.**
- [x] 7. `harness.plan` / `harness.mode_changed` in `mapJobEventToHarnessEvent`'s pass-through list, with `remote-session.pass-through.test.ts` reading the type union from `types.ts` so the *next* new type cannot be forgotten.
- [ ] 8. Pinned `opencode-ai` in the Worker Dockerfile. **Phase 3.** `orchestra-agent` was already on the sandbox PATH, so phase 1 needed no Dockerfile change at all.
- [x] 9. Tests: NDJSON codec (framing, split frames including one byte at a time, malformed input); the parity suite instead of recorded fixtures — an equality assertion against the reference implementation is strictly stronger, and it needs no live binary or model because both sides run `ScriptedProvider`.

## Open questions

| # | Question |
|---|---------|
| Q-01 | **Still open, and deliberately untouched by phase 1.** Managed-identity token refresh under an agent that reads a static key — proxy, restart, or api-key-only? Our own agent refreshes internally, so `orca-acp` sidesteps this entirely; it becomes real the moment opencode arrives, and it remains the highest-risk item in this spec. |
| Q-02 | Does Copilot CLI require GitHub entitlement under BYOK, and does `COPILOT_OFFLINE=true` remove it? Decides whether Copilot is usable by workshop attendees at all. |
| Q-03 | Git handoff. `git-handoff.ts` auto-commit/push is Worker-side and harness-agnostic today ([agent-harness.md](../agent-harness.md)) — confirm it stays so when the agent is a subprocess that may stage or commit on its own. |
| Q-04 | Does an ACP agent get the `orca` CLI (task notes, PR creation)? It is on `PATH` in the sandbox regardless; the question is whether the spec promises it, since prompt directives are an Orca-harness concept. |

## Related docs

- [agent-modes.md](agent-modes.md) — the mode vocabulary this adapter enforces
- [harness-selection.md](harness-selection.md) — how a job/session picks a harness
- [../agent-harness.md](../agent-harness.md) — the harness this one sits beside
- [../decisions.md](../decisions.md) — ADR-20
