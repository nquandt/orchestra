# Prompt for the next agent — ACP over the Orca agent, then plan mode

Copy everything below the line into a fresh session at `C:\repos\orchestra`.

---

You are implementing the **Agent Client Protocol (ACP)** end to end against Orchestra's *own* agent, and then adding **plan mode**. You are **not** integrating opencode or Copilot CLI — that is the phase after this one, and doing it now would mix two sources of failure.

The sequencing is deliberate and is the whole point of this brief: build both halves of the protocol against a known-good agent whose behavior you can diff against, *then* swap the agent out. Read "Why this order" before you start — it changes what "done" means.

## Read first

Three specs were written for this work on 2026-08-05. They are the design of record:

1. [`spec/openspecs/acp-harness.md`](../spec/openspecs/acp-harness.md) — the protocol adapter. **Note the correction below: its `SessionRuntime` seam is at the wrong altitude and you are expected to change it.**
2. [`spec/openspecs/agent-modes.md`](../spec/openspecs/agent-modes.md) — `agent`/`plan`/`ask`, enforced by tool gating.
3. [`spec/openspecs/harness-selection.md`](../spec/openspecs/harness-selection.md) — `Jobs.Harness`, `Jobs.AgentMode`, the plumbing table.
4. [`spec/decisions.md`](../spec/decisions.md) **ADR-20** — why ACP rather than a CLI integration, and the four decisions that govern this.
5. [`AGENTS.md`](../AGENTS.md) — migration rules, the TS layering rule, "structured records over text parsing".

Protocol reference: <https://agentclientprotocol.com> — schema, session modes, agent plan. Read the schema page before writing the codec; do not infer message shapes from the specs above, which paraphrase.

## Why this order

Running our own agent as a subprocess is, on its face, pure overhead — the in-process path already works. That is not what phase 1 buys. It buys three things:

- **An exact test oracle.** The existing in-process path is the reference implementation. Feature parity is not a judgment call: the same scripted scenario driven through both paths must produce the *same `HarnessEvent` stream*. No external agent gives you that.
- **The hardest unknown does not apply yet.** `acp-harness.md` Q-01 — refreshing a managed-identity Foundry token under an agent that reads a static key — is the highest-risk item in the design. **Our own agent handles token refresh internally**, so phase 1 sidesteps it entirely and you must not try to solve it. Leave Q-01 open.
- **A conformance harness for later.** By the end of phase 1 you own a recorded-fixture test suite for the client side. Adding opencode then means proving one binary against tests that already exist.

If phase 1 lands and phase 3 is never done, the work is still worth having — but only if the client side is genuinely agent-agnostic. Anything you special-case for "it's our agent" defeats the exercise. Where you are tempted, add a test instead.

## Architectural correction — read this before touching code

`acp-harness.md` proposes extracting `interface SessionRuntime` from `AgentHarness`'s whole public surface (`run`, `abort`, `listModels`, …) and writing a second implementation of it. **That is the wrong seam**, and following the spec literally here will cost you a rewrite.

`AgentHarness` owns the *multi-turn policy*: auto-continue heuristics, deliverables checks, `NEEDS_HUMAN` detection, step-limit continuation, idle timeout, rate-limit retry. **opencode will never implement any of that**, and neither will any other ACP agent. So that policy must stay on the client side of the protocol, above it, shared by every harness. Putting the seam at `SessionRuntime` would force each adapter to re-implement the harness.

The seam belongs one layer lower, around the **single turn**:

```typescript
// Orchestra.Harness/src/types.ts — what AgentHarness drives, instead of AgentSession directly
export interface TurnExecutor {
  prompt(text: string): Promise<void>;
  subscribe(handler: (e: AgentEvent) => void): () => void;
  abort(): Promise<void>;
  setModel(model: ModelInfo): void;
  setSystemPrompt(text: string): void;
  setTools(tools: ToolDefinition[]): void;   // added by phase 2
  readonly model: ModelInfo;
}
```

`AgentSession` (`Agent/src/session.ts:10-19`) already has almost exactly this shape — that is the signal you have found the right line. So:

- `AgentHarness` keeps **all** of its policy and gains an injected executor; the default stays the in-process `createSession(...)` it builds today at `agent-harness.ts:534-543`.
- `AcpTurnExecutor` implements the same interface by driving a subprocess over ACP.
- `SessionRuntime` from the spec is not needed. **Update `acp-harness.md` to say so**, with a sentence on why — a spec that no longer matches is either fixed or archived (`spec/roadmap.md` standing rule).

The mapping from ACP back to `AgentEvent` (not `HarnessEvent`) falls out of this: the executor sits where `AgentSession` sat, so it speaks `AgentSession`'s vocabulary, and `AgentHarness` decorates with `turnId` and harness lifecycle exactly as it does now. That is why the parity test can be an equality assertion.

---

## Phase 1 — ACP over Orca, at parity

### 1a. The ACP server: `orchestra-agent acp`

A new command in `src/Orchestra.Agent/src/cli.ts` (which already has a `--json-events` stdout-JSONL mode — same idea, real protocol). It wraps `createSession()` and serves ACP over stdio: `initialize`, `session/new`, `session/prompt`, `session/cancel`, emitting `session/update` notifications translated from `AgentEvent`.

**The single most likely way to break this: stdout is the protocol channel.** Anything that writes to stdout — a stray `console.log`, a tool that prints, a dependency's warning — corrupts the frame stream and the failure looks like a protocol bug, not a logging bug. Before writing the codec, audit what can reach stdout in the agent path and route all of it to stderr. Add a test that asserts stdout contains only well-formed frames for a scripted session.

Keep the ACP server in `@orchestra/agent` or a thin package that depends on it, **not** in `@orchestra/harness` — the layering rule is Agent → Harness → AgentClient → consumers, and the server must not depend on the harness it will be driven by.

### 1b. The ACP client: `AcpTurnExecutor`

In `src/Orchestra.Harness/src/acp/`: NDJSON framing codec, JSON-RPC request/response correlation, subprocess lifecycle (spawn, abort, non-zero exit → surfaced as a turn error), and `SessionUpdate` → `AgentEvent` translation.

Test the codec against **partial reads and split frames**. A JSON-RPC-over-stdio implementation that assumes one chunk equals one message works perfectly until output crosses a pipe buffer boundary, which in practice means it works in tests and fails on long tool results.

### 1c. Selection plumbing

Implement `harness-selection.md`'s plumbing table so a job can ask for this path — migration `003_harness_and_mode.sql`, `Jobs.Harness`, `ORCHESTRA_HARNESS`, worker registry, `createSessionRuntime`-equivalent wiring at `worker.ts:89`. Harness id **`orca-acp`** runs our agent as a subprocess; `orca` / NULL stays in-process.

**Do not change the default.** `orca` in-process remains what every existing job and session gets. `orca-acp` is opt-in until parity is proven, and even then flipping the default is a separate decision with its own evidence.

You may defer `Jobs.AgentMode` and the mode plumbing to phase 2 if that keeps the migration honest — but if you do, write **one** migration in phase 2 rather than amending 003. Migrations are immutable once applied (`AGENTS.md` § Database Migrations); this is not negotiable and the local stack will not save you, because it starts from empty every run.

### The parity gate — phase 1 is not done until this passes

Build `scripts/verify-acp-parity.sh` (model it on `scripts/verify-session-files.sh`) plus a behavior test that:

1. Runs a scripted scenario through the in-process executor using the existing `ScriptedProvider` seam, capturing the `HarnessEvent` stream.
2. Runs the **same** scenario through `AcpTurnExecutor` against `orchestra-agent acp`.
3. Asserts the two streams are equal after normalizing only what is legitimately non-deterministic — timestamps, tool-call ids, pids. **Normalize by field, explicitly.** A loose comparison that ignores whole event types will pass while the feature is broken, which is the exact failure ADR-19 is about.

Cover at minimum: a multi-turn session, a tool call with a large result (the pipe-buffer case), an aborted turn, a turn hitting the step limit, and an error turn. Then run a **real** session end to end via `./dev.sh` and the local stack, because scripted providers do not exercise the subprocess under real timing.

**Stop at this gate and report before starting phase 2.** If parity does not hold, that finding is more valuable than proceeding — say what diverged and why.

---

## Phase 2 — plan mode

Only after the gate. Implement `agent-modes.md`:

- `buildToolsForMode()`, `AgentSession.setTools()`, the read-only bash allowlist (reject on shell metacharacters over the whole string — do not parse shell grammar).
- The `plan` tool and the `harness.plan` / `harness.mode_changed` events, ACP-shaped, full-replacement semantics.
- `session/set_mode` + `current_mode_update` on both sides of the protocol, so the mode surface is proven now rather than discovered when opencode arrives.
- `POST /api/sessions/{id}/mode`, the `/mode` TUI command, and the web surfaces: mode switcher in the composer (`Thread.tsx:206-243`), Plan tab in `SessionFiles.tsx:86`, `useSessionPlan` modeled on `useSessionFs`.

Include `ask` as well as `plan` — it is the same tool set minus the `plan` tool plus a different prompt directive, so it is nearly free, and shipping the switcher with a visibly missing third option is worse than not shipping it.

**Tests must assert the refusal, not the success** (ADR-19: *a control that never fires looks identical to a control that is working*). The ones that matter: `write`/`edit`/`git-commit` are absent from the tool list in plan mode and a call to one returns a tool error; the allowlist rejects each metacharacter class; and a plan-mode session leaves the working tree **byte-identical**.

Do **not** implement `session/request_permission` handling in this phase. Our agent is gated at tool construction, which is stronger; the permission path is for agents whose tools we do not control, and belongs with opencode.

## Explicitly not in scope

- opencode, Copilot CLI, any external binary. No `npm i -g` in the Dockerfile.
- `acp-harness.md` Q-01 (Foundry token refresh under a static-key agent). Leave it open — see "Why this order".
- Plan *approval* as a gate, and per-tool interactive approval (`ask` v2).
- Flipping the default harness; per-project or per-user harness defaults.
- The Reviewer-role fix noted in `agent-modes.md` and `roles.md` — real, but a separate change.

## Things that will bite you

1. **`mapJobEventToHarnessEvent` ends in `default: return null`** (`AgentClient/src/remote/remote-session.ts:99`). Any new event type not added to its pass-through list (`:78-95`) is **silently dropped at the client** — it persists to SQL, survives replay, and never renders. No test of the emitting side catches this. It will bite you on `harness.plan`.
2. **Both sandbox services need the new env vars** — `AcaSandboxService.cs` *and* `DockerSandboxService.cs`. They drift independently, and only the local one is covered by the regression loop.
3. **`src/Orchestra.Worker/src/bootstrap/git-env.test.ts` already fails on Windows** (backslash escaping), confirmed against a clean tree. Do not chase it; do not "fix" it as part of this.
4. **Web tests are vitest, not bun test.** `scripts/test-ts.sh` deliberately excludes Web; run `bun run --cwd src/Orchestra.Web test` separately.
5. **`Thread.tsx:129-150` documents a memoization landmine** — `MESSAGE_COMPONENTS` must stay a module constant or the thread renders empty. Read that comment before touching the transcript; it has already caused one wrong conclusion that assistant-ui was at fault.
6. **Regenerate the API contract** (`scripts/generate-api-types.sh`) after DTO changes, or the drift gate fails the pipeline.
7. **Commit with `--no-gpg-sign`** in this repo — commits hang otherwise.
8. Migrations run on API startup, so a deploy is `./deploy.sh --api --processor`, **API first** (`AGENTS.md:165`).

## Definition of done

- `dotnet build Orchestra.slnx` clean; `scripts/verify-fast.sh` green; `bun test` green in Agent, Harness, AgentClient; Web `test`, `typecheck`, `bundle` clean.
- `scripts/verify-local-stack.sh` green from a cold database, with the pre-existing skips unchanged.
- `scripts/verify-acp-parity.sh` green, and a real `orca-acp` session driven end to end through the web UI.
- A plan-mode session in the browser: mode switcher visible, plan renders in the Plan tab and updates as it changes, working tree unmodified.
- **Specs updated to match what you built** — `acp-harness.md` (the `TurnExecutor` correction, status), `agent-modes.md` and `harness-selection.md` (status + `Requirements — implementation` checkboxes), and a note under ADR-20 if any of its four decisions turned out differently in practice. This is a standing cultural rule here, not documentation polish.
- A `handoffs/HANDOFF-acp-*.md` covering what shipped, what surprised you, and what phase 3 (opencode) inherits.

## Stop and ask

- If parity cannot be reached and the reason looks like a **design** problem rather than a bug — particularly if it suggests multi-turn policy needs to move across the protocol boundary. That would invalidate ADR-20 decision 2 and is the owner's call, not yours.
- Before adding any dependency, or any egress to a host not already in the allow-list (`spec/security.md` § Egress Policy).
- If phase 1 turns out to want a schema change beyond `Harness`/`AgentMode`.

Work in phase order and report at the parity gate. Do not compress the phases to finish faster — the gate is the deliverable.
