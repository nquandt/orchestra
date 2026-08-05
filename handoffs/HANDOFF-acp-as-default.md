# HANDOFF — ACP is the default path

**Date:** 2026-08-05
**Status:** 🟢 Delivered. `orca-acp` is what a worker sandbox runs when nothing else is asked for.
**Predecessor:** [`HANDOFF-acp-over-orca.md`](HANDOFF-acp-over-orca.md) — phases 1–2 of ADR-20.

---

## 1. What changed, in one line

A job or remote session with **no harness of its own** now runs `@orchestra/agent` as a subprocess
over the Agent Client Protocol. The local TUI still runs in-process, and so does anything that asks
for `orca` explicitly.

```
scripts/verify-acp-parity.sh    →  6 passed, 0 failed  (parity suite now 12 scenarios)
scripts/verify-agent-modes.sh   → 14 passed, 0 failed, 2 skipped
scripts/verify-local-stack.sh   → 45 passed, 0 failed, 2 skipped  — every session in it now ACP
scripts/verify-session-files.sh → 25 passed, 0 failed, 0 skipped
dotnet test                     → 234/234
Web typecheck · test (51) · bundle · e2e (5) · scripts/test-ts.sh → clean
```

Live proof on the local stack, on a session created with **no `harness` field at all**:

- the worker logged `harness "orca-acp": spawning orchestra-agent acp`;
- the job recorded `inputTokens: 1497, outputTokens: 76, costUsd: 0.0001` — it recorded **0** before;
- `context_compose` events carry real figures, so the transcript's context indicator works;
- asked whether it may `git commit`, the agent answered *"No — because the developer instructions
  state: 'Do NOT run git commit, git push, or git checkout…'"*, quoting a worker directive it had
  no way to know unless the system prompt crossed the protocol.

## 2. The finding that mattered

**Phase 1's `orca-acp` ran with an empty system prompt.**

`AgentHarness` composes it from the worker profile, `AGENTS.md`, the validation directive, the agent
definition and the mode directive. `AcpTurnExecutor.setSystemPrompt()` logged and discarded it, and
the server defaulted to `""`. So an opt-in ACP session ran with **no Orchestra instructions at all**.

The parity gate could not see it, and the reason is worth internalising: **both sides of that gate
run `ScriptedProvider`, which ignores the system prompt.** Two runs produce byte-identical event
streams whether the prompt crossed or not. A gate is only as good as what its fixture can observe,
and mine could not observe the single most important input to the agent.

`ScriptedProvider` now records the prompt it was handed (and writes it out when it runs inside the
subprocess, since the parent cannot read a child's memory), and the suite asserts the two prompts
match. That test fails against the old code.

Four more gaps, all of which would have shipped as the default:

| Gap | Consequence | Fixed with |
|---|---|---|
| Usage never crossed | **Every ACP session reported zero spend** — a governance control failing open | `usage_update` + token split under `_meta` |
| Context usage lost | The transcript's context indicator went blank | `usage_update`'s `used`/`size` |
| `setModel` a no-op | `/model` and the web switcher silently stopped working | `session/set_config_option` (standard ACP) |
| Resume dropped history | A resumed session came back with no memory of itself, silently | history under `_meta` |

## 3. Where ACP and Orchestra genuinely disagree

**Session ownership.** `session/load` and `session/resume` both hand the agent a `sessionId` and
expect *it* to replay the conversation it persisted. Orchestra owns session state in `JobEvents` and
resumes into a **fresh sandbox** — there is nothing for the agent to load. The history has to travel
client → agent and ACP has no field for it. Same for the composed system prompt.

Both ride `_meta` under `orchestra.dev/session`, which is the protocol's sanctioned extension point
("reserved by ACP to allow clients and agents to attach additional metadata"), and both degrade to
today's behavior for an agent that ignores them.

**This is worth raising upstream.** Platform-owned session state does not look like our problem
alone — anything that runs agents in ephemeral compute has it.

**Token accounting.** `usage_update` carries `{used, size, cost}` and no input/output split, but the
Processor accumulates and prices from the split. Ours supplies it via `_meta`; a third-party agent
sending only standard fields gets context usage and cost, and its token columns stay 0. Cost is what
spend caps enforce, so an agent reporting `cost` is governed correctly — one reporting neither is not.

## 4. Things that will bite you

1. **Do not delete the in-process harness.** It is the local TUI's default *and* the reference
   implementation the parity gate diffs against. Delete it and the gate has nothing to compare to —
   at which point both findings above become the kind of thing you discover in production.
   `HarnessRegistryConformanceTests` asserts it stays on the list.

2. **NULL means "this platform's default", not `orca`.** That is the entire reason the default could
   move without a backfill — including rows created before the column existed, for which nobody
   chose anything. If anyone ever "tidies" `resolveHarness` to return a literal for NULL, the next
   default change needs a data migration. There is a test for this.

3. **`ORCHESTRA_DEFAULT_HARNESS` pins the old behavior** without a migration or a redeploy of
   anything but config, if the flip misbehaves in an environment we cannot reproduce.

4. **The local TUI is decided by `cfg.runtime`, not by the row.** `resolveHarness(id, runtime)` —
   drop the second argument and a developer's `orca agent tui` starts spawning subprocesses.

5. **A fake model cannot observe a system prompt.** Anything you assert by comparing two
   `ScriptedProvider` runs is blind to prompts, tools and model choice. Assert those directly.

6. **Everything from the previous handoff still applies** — the `default: return null` trap, stdout
   as the protocol channel, stale sandboxes making `verify-session-files.sh` fail for unrelated
   reasons.

## 5. What phase 3 (opencode) inherits

Much more than it did a day ago, because the default flip forced the gaps closed:

- `session/set_config_option`, `usage_update`, mode switching and resume are implemented and
  exercised on every session we run, rather than being opt-in paths kept alive by tests.
- Adding opencode should be a registry row in `harness-registry.ts` plus the matching entry in
  `HarnessCatalog.cs` — the conformance test fails if you forget the second.

Still genuinely open:

- **Q-01**, unchanged: managed-identity token refresh under an agent that reads a static key. Our
  agent refreshes internally, so this stays hypothetical until a third-party agent arrives.
- **`session/request_permission`.** Unnecessary for an agent we gate at tool construction; required
  for one whose tools we do not build. `AcpConnection` answers unknown agent→client requests with
  `methodNotFound` rather than hanging, so an agent that asks gets a reply today.
- **The token split**, above.
- **A pinned `opencode-ai`** in the Worker Dockerfile. Pin it.
