# HANDOFF — ACP over Orca, and agent modes

**Date:** 2026-08-05
**Status:** 🟢 Delivered. Phase 1 (ACP against our own agent, at parity) and phase 2 (plan/ask modes)
both shipped. Phase 3 — opencode and Copilot CLI — is untouched and is what this brief hands over.
**Brief this answers:** [`PROMPT-acp-over-orca.md`](PROMPT-acp-over-orca.md)

---

## 1. What shipped

**The parity gate passes.** That was the deliverable, and it is worth stating precisely what it
means: the same scripted scenario driven through the in-process executor and through
`orchestra-agent acp` as a subprocess produces the **same `HarnessEvent` stream**, after normalizing
only timestamps and tool-call ids, by name. Seven scenarios — a plain reply, a tool call, a large
tool result, a multi-turn session, a step-limit turn, an errored turn, an aborted turn.

```
bash scripts/verify-acp-parity.sh     →  6 passed, 0 failed
bash scripts/verify-agent-modes.sh    → 13 passed, 0 failed, 2 skipped
dotnet test                           → 233/233   (was 226)
bash scripts/test-ts.sh               → all packages
Web: typecheck · test (51) · bundle   → clean
```

Plus two real sessions on the local stack against a live Foundry model:

- **`orca-acp`** — subprocess spawned, tool call executed inside it, answer correct, event ordering
  identical to the in-process path (`message_end` before `tool_execution_start`, as `loop.ts` does).
- **`plan` mode** — the agent published a seven-step plan through the `plan` tool, found `write`
  absent, explained the limitation in prose, told the user to switch to Agent mode, and left the
  working tree byte-identical.

### The seam, and why the spec was wrong about it

`acp-harness.md` proposed `SessionRuntime`, extracted from `AgentHarness`'s whole public surface.
**Do not go back to that.** `AgentHarness` owns the multi-turn policy — auto-continue, deliverables,
`NEEDS_HUMAN`, step-limit continuation, idle timeout, rate-limit retry — and no ACP agent will ever
implement any of it. A seam there makes every adapter re-implement the harness.

The seam is `TurnExecutor`, around the **single turn**. `AgentSession` already had almost exactly
that shape, which is how you know it is the right line. The consequence is the whole reason the gate
can be an equality assertion: the executor stands where `AgentSession` stood, so it speaks
`AgentEvent`, and `AgentHarness` decorates with `turnId` and lifecycle exactly as before.

`worker.ts:89` needed **no change at all** — the factory is the harness's own default and reads
`cfg.harness`, so the worker never learns that more than one harness kind exists.

### Files that matter

| | |
|---|---|
| `Agent/src/acp/protocol.ts` | Wire types, transcribed from the schema. Mode-id mapping both ways. |
| `Agent/src/acp/codec.ts` | NDJSON framing. `NdjsonDecoder` holds a remainder across pushes. |
| `Agent/src/acp/server.ts` | The agent as an ACP server; `serveAcpOverStdio` redirects stdout. |
| `Harness/src/types.ts` | `TurnExecutor`, `AgentMode` re-export, `harness.plan`, `harness.mode_changed`. |
| `Harness/src/acp/translate.ts` | `SessionUpdate` → `AgentEvent`, reconstructing what ACP has no update for. |
| `Harness/src/acp/executor.ts` | `AcpTurnExecutor`. Serializes updates behind the turn. |
| `Harness/src/executor-factory.ts` | The only place that knows more than one agent kind exists. |
| `Agent/src/tools/readonly-bash.ts` | The allowlist. Rejects metacharacters on the whole string. |
| `Agent/src/tools/plan.ts` | The `plan` tool. Full replacement, never a delta. |

---

## 2. What surprised me

### The docs pages disagree with the schema, on three fields

I fetched `agentclientprotocol.com/protocol/schema` first and it gave me a discriminator called
`kind`, stop reasons like `"Completed"`, and plan entries shaped `{summary, status}`. **All three are
wrong.** The authoritative `schema/v1/schema.json` says `sessionUpdate`, `end_turn`, and
`{content, priority, status}`. Every one of those would have compiled, run, and produced an empty
transcript against a real agent.

Read the schema file. It is at
`gh api repos/agentclientprotocol/agent-client-protocol/contents/schema/v1/schema.json`.

### The gate found two real bugs, which is the point of building it

1. **Unstreamed text cannot cross the protocol.** Over ACP a message *is* the sum of its chunks. A
   provider that returns text without streaming it is visible in-process and simply absent over ACP.
   The server now chunks any unstreamed remainder at `message_end`. `ScriptedProvider` was the
   offender and now streams its exhausted-script text — a fixture that returns text it never streamed
   is not a weaker fixture, it is a *different* one, and it was manufacturing a divergence no real
   backend could produce.

2. **A mode switch was announced twice.** `session/set_mode` is answered with a
   `current_mode_update`, so a switch we initiated came back to us and both paths emitted. Found by
   driving a real session, not by a test. `AgentHarness.announce()` now dedupes, and there is a
   regression test.

There was also an ordering bug the gate caught immediately: emitting `AgentEvent`s without awaiting
handlers let `turn_end` overtake the `agent_end` that is supposed to suppress it. The in-process loop
awaits each handler; the executor now does too. Two extra events in the stream, invisible any other
way.

### The temptation to cheat, and where it appears

The fastest way to pass parity is to smuggle `message_end` across as `_meta` on an empty chunk. It
works, it is even legal ACP, and it proves **nothing**, because no other agent would ever send it.
The client reconstructs the assistant message from chunks and tool-call updates instead — including
the one-update buffering that gets `message_end` to fire *before* `tool_execution_start` with the
`toolCall` blocks attached, which is what in-process does.

If you find yourself adding a field only our agent sends, that is the failure mode this whole phase
ordering exists to prevent. Add a test instead.

### The one declared divergence

`context_compose`, `context_compress_start`, `context_compress_end`, `context_retry` and
`agent.memory_snapshot` appear in-process and not over ACP. They are telemetry about how
`@orchestra/agent` manages **its own** context window; an ACP agent manages its own and the protocol
has no update for any of it.

It is a named list in `parity-fixture.ts`, and `assertOnlyKnownDivergences()` checks it **from both
directions** — a type missing for any other reason fails the gate, and a type appearing only over ACP
fails it too. Dropping whole event types from a comparison is exactly the ADR-19 failure; this is the
narrowest honest version of it.

---

## 3. Things that will bite you

1. **`mapJobEventToHarnessEvent` still ends in `default: return null`.** It is now guarded:
   `remote-session.pass-through.test.ts` parses the `HarnessEvent` union out of `types.ts` and fails
   if a type is neither mapped nor on an explicit exemption list with a stated reason. Add your event
   to the union and that test tells you what you forgot. It has a `declared.length > 15` guard so the
   regex silently matching nothing cannot make it pass vacuously.

2. **stdout is the protocol channel, and an audit is not a guarantee.** `serveAcpOverStdio` captures
   the real stdout handle and then points `process.stdout.write` at stderr, so a dependency that
   prints lands in the logs rather than in the frame stream. `scripts/acp-stdout-probe.ts` drives a
   real subprocess (including a `bash` tool that prints) and classifies every stdout line.

3. **The parity fixture needs `bun` to spawn `cli.ts` directly** (`process.execPath run <cli>`), not a
   PATH lookup for `orchestra-agent`. In the sandbox image the shim exists at
   `/usr/local/bin/orchestra-agent`; on a dev machine it does not.

4. **Both sandbox services need the env vars**, and both inject only when set. An empty
   `ORCHESTRA_HARNESS` and an absent one must mean the same thing, or the registry lookup takes a
   different branch than every existing job takes.

5. **`Jobs.InputTokens`/`CostUsd` read 0 for an ACP session.** Harmless for `orca-acp`; a
   governance control that fails open the moment opencode arrives. ACP v1 has `usage_update`.

6. **`src/Orchestra.Worker/src/bootstrap/git-env.test.ts` still fails on Windows** (backslash
   escaping). Pre-existing, untouched, confirmed against a clean tree. Not chased.

7. The tool is named **`git_commit`**, not `git-commit`, despite what both specs say.

8. **Leftover sandboxes make `verify-session-files.sh` fail for a reason that has nothing to do with
   your change.** Every worker subscribes to the same `job-commands` subscription and abandons
   messages that are not its own; with eight stale containers running, a command hits max delivery
   count and is dead-lettered before the right worker ever sees it. It presents as
   `no matching event within 40s` on every `fs_*` assertion, which reads exactly like a broken
   command path. `scripts/reap-sandboxes.sh` only removes *stopped* containers —
   `docker ps --format '{{.Names}}' | grep orchestra-worker | xargs -r docker rm -f` is what actually
   clears it. The same run went 8 failures → 25/0/0 with no code change.

---

## 3b. CI ran for the first time, and needed the round of fixing that was predicted

`HANDOFF.md` said of the local-stack workflow: *"it is `actionlint`-clean, but CI triggers only on
`pull_request` and nothing is pushed, so it has never run. Assume one round of fixing when it first
executes."* Opening this PR executed it. **It is now green** — all three checks, including the new
parity gate and agent-modes steps.

Three failures, all pre-existing and all the same root cause wearing different clothes. I attributed
the first by running the same workflow on the base branch via `workflow_dispatch`, where it failed
identically — worth doing before assuming your own change is at fault.

**The root cause: CI has no Foundry credentials, so no worker can start at all.** The harness builds
a `FoundryClient` before it can serve anything. Every session therefore dies on startup, and three
different checks reported that as a product failure:

1. `verify-session-files.sh` checked for the container exactly once, the moment the status flipped
   to Running, and reported `status=Running container=0`. That was a genuine race *as well* — the
   Processor and the docker daemon set those two facts independently — but fixing the race only
   revealed the real message. **Lesson: the failure output has to include the container's logs**,
   because a worker that crashes on startup is gone from `docker ps` before anything can ask it why.
   That one line is what turned three guesses into a diagnosis.

2. Same script, sandbox tier: now reports **SKIP**, matching the posture it already took one section
   down for the per-turn summary. The distinction is read from the worker's own log — only
   `Foundry config not found` becomes a skip; any other provisioning failure still fails.

3. The Playwright cover, same treatment. It needed two passes, because **attachable is not the same
   as alive**: a worker missing its config still starts, clones, reports itself Running, and *then*
   dies. The first fix checked only the terminal status, so the first two tests passed (they need
   the page, not the sandbox) and the third hung 90 seconds on an `fs_list` nothing would answer.
   Checking the event log at the moment of attach covers both orderings.

**What this costs.** In CI those tiers are skipped, so the sandbox-dependent assertions are not
covering anything there — they cover locally, where credentials exist. That is the honest position
and it is now visible in the run output rather than implied. If you want them to actually run in CI,
the fix is credentials (or a scripted-provider worker profile), not a weaker assertion.

---

## 4. What phase 3 (opencode) inherits

**Everything on the client side already exists and is tested.** Adding opencode should be a registry
row plus whatever its own quirks demand:

```typescript
// Harness/src/harness-registry.ts
{ id: "opencode", binary: "opencode", args: ["acp"], env: (cfg) => ({ … }) }
```

…and the same row in `Domain/Models/HarnessCatalog.cs`, or `HarnessRegistryConformanceTests` fails
— which is the point of that test.

What is genuinely still open:

- **Q-01, untouched and unchanged.** Managed-identity token refresh under an agent that reads a
  static key. Our agent refreshes internally so phase 1 sidestepped it entirely, deliberately. It is
  still the highest-risk item in `acp-harness.md`, and the loopback token-injecting proxy is still
  the option that generalizes.
- **`session/request_permission`.** Not implemented, deliberately: our agent is gated at tool
  construction, which is stronger. `AcpConnection` answers unknown agent→client requests with
  `methodNotFound` rather than ignoring them, so an agent that asks gets a reply instead of hanging.
  Implementing it properly is opencode's prerequisite, because opencode's tools are not ours to gate.
- **Usage reporting** — see bite #5.
- **A pinned `opencode-ai` in the Worker Dockerfile.** Pin it. An unpinned agent CLI is an unpinned
  change to how every session behaves, arriving on an image rebuild with no commit.
- **Playwright cover for the mode switcher and Plan tab.** Not done; it wants a session in a known
  mode, which is a fixture change rather than a test change. The existing `pageerror` listener does
  cover the new components loading.

### The conformance harness you now own

`scripts/verify-acp-parity.sh` is the thing to point a new binary at. It cannot assert *equality*
for an agent that is not ours — no reference stream exists — but the codec suite, the stdout probe,
and `assertOnlyKnownDivergences()` all transfer unchanged, and the translation layer they exercise is
the one opencode will use.

That was the argument for doing phase 1 first, and it held: the protocol client was debugged against
an agent whose behavior could be diffed, so when opencode misbehaves you will know it is opencode.
