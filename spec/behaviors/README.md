# Behavior catalog

Orchestra captures **expected behaviors** as small, deterministic tests that run on every push — without live Foundry calls or UI e2e.

The TUI is treated as a **thin wrapper** around harness, pipeline, and agent-client features. We test command dispatch and transcript effects, not OpenTUI rendering.

## Layout

```
spec/behaviors/           ← human-readable behavior specs (this folder)
tests/fixtures/           ← shared workspaces + recorded harness events
tests/behaviors/helpers.ts← repo-root discovery, scenario loaders
src/**/behaviors/         ← TUI behavior tests (mocked dependencies)
src/**/scenarios/         ← agent / harness / client scenario tests
src/**/*.test.ts          ← unit tests (aliases, pure helpers)
```

## Test tiers

| Tier | Cost | When | Examples |
|------|------|------|----------|
| **L0 — Unit** | Free | Every push | Alias parsing, prompt builders, pipeline DAG |
| **L1 — Scenario** | Free | Every push | TUI `/validate`, scripted agent tool loop, harness event replay |
| **L2 — Integration** | Docker | CI only | Testcontainers SQL (`RequiresDockerFact`) |
| **L3 — Live Foundry** | Credits | Manual / nightly (future) | Provider drift smoke tests |

Default `orca pipeline validate` runs **L0 + L1** via `./scripts/test-ts.sh` plus `dotnet test`.

## Behavior index

| ID | Spec | Test file | Tier |
|----|------|-----------|------|
| `tui/slash-help` | [tui/slash-help.md](tui/slash-help.md) | `src/Orchestra.Cli/src/agent-tui/behaviors/slash-help.behavior.test.ts` | L1 |
| `tui/slash-validate` | [tui/slash-validate.md](tui/slash-validate.md) | `src/Orchestra.Cli/src/agent-tui/behaviors/slash-validate.behavior.test.ts` | L1 |
| `tui/slash-model` | [tui/slash-model.md](tui/slash-model.md) | `src/Orchestra.Cli/src/agent-tui/behaviors/slash-model.behavior.test.ts` | L1 |
| `tui/validate-logger` | [tui/validate-logger.md](tui/validate-logger.md) | `src/Orchestra.Cli/src/agent-tui/validate-tui.test.ts` | L0 |
| `agent/grep-tool-loop` | [agent/grep-tool-loop.md](agent/grep-tool-loop.md) | `src/Orchestra.Agent/src/scenarios/grep-tool-loop.behavior.test.ts` | L1 |
| `harness/scripted-turn` | [harness/scripted-turn.md](harness/scripted-turn.md) | `src/Orchestra.Harness/src/scenarios/scripted-harness.behavior.test.ts` | L1 |
| `agent-client/transcript-from-events` | [agent-client/transcript-from-events.md](agent-client/transcript-from-events.md) | `src/Orchestra.AgentClient/src/scenarios/transcript-replay.behavior.test.ts` | L1 |

## How to add a new behavior

### 1. Write the spec (1 short doc)

Create `spec/behaviors/<area>/<name>.md`:

```markdown
# behavior: tui/slash-foo

## Trigger
User runs `/foo` in the agent TUI.

## Expected outcome
- Notice shows "…"
- Transcript gains a log line containing "…"
- Underlying `runPipeline` / harness / API is called with …

## Test tier
L1 — scenario (mocked pipeline)

## Test file
`src/Orchestra.Cli/src/agent-tui/behaviors/slash-foo.behavior.test.ts`
```

Add a row to the index table in this README.

### 2. Pick the test tier

**TUI slash command** → L1 in `src/Orchestra.Cli/src/agent-tui/behaviors/`:

- Import `./_setup.js` first (mocks `@orchestra/pipeline`).
- Use `createTuiTestHarness()` from `_tui-deps.ts`.
- Assert on `notice`, `error`, `transcript` — not React/OpenTUI DOM.

**Agent tool loop / multi-step model** → L1 with `ScriptedProvider`:

```typescript
const provider = new ScriptedProvider([
  { toolCalls: [{ name: "grep", arguments: { pattern: "foo" } }] },
  { text: "Done." },
]);
const session = createSession({ cwd, model: TEST_MODEL, client: provider, tools: buildTools() });
```

**Replay recorded session** → L1 fixture in `tests/fixtures/harness-scenarios/<name>/events.jsonl`:

```typescript
import { loadHarnessScenarioSync } from "../../../../tests/behaviors/helpers.ts";
const events = loadHarnessScenarioSync("my-scenario") as HarnessEvent[];
```

To capture a fixture from a real session, copy `~/.orca/sessions/<id>/events.jsonl` into `tests/fixtures/harness-scenarios/<name>/` and trim sensitive lines.

**Pure helper / reducer** → L0 unit test next to the source file (`*.test.ts`).

### 3. Name the test

Use the behavior id as the `describe` block name:

```typescript
describe("behavior: tui/slash-foo", () => { ... });
```

Optional file-level comment: `/** @behavior tui/slash-foo */`

### 4. Run locally

```bash
./scripts/test-ts.sh              # all TS tests
cd src/Orchestra.Cli && bun test src/agent-tui/behaviors/slash-foo.behavior.test.ts
./scripts/validate.sh             # full L1/L2 contract
```

### 5. Wire CI (usually automatic)

Behaviors picked up by `./scripts/test-ts.sh` run in:

- `orca pipeline validate` (sandbox + CI contexts)
- Worker pre-push gate (`.orchestra/pipeline.yaml` → `test-ts` step)

No Foundry credentials required for L0/L1 tests.

## ModelProvider and ScriptedProvider

The agent loop depends on `ModelProvider` (`src/Orchestra.Agent/src/provider/model-provider.ts`), implemented by:

- `FoundryClient` — live Azure Foundry (production)
- `ScriptedProvider` — deterministic script steps (tests)

Harness accepts injection via `AgentHarnessOptions.modelProvider` + `model` for end-to-end harness scenarios without network.

**Foundry cassettes (future L3):** record HTTP streaming responses once with `ORCHESTRA_RECORD_FOUNDRY=1`, replay in narrow parsing tests. Prefer `ScriptedProvider` for behavioral scenarios — cassettes are for wire-format edge cases only.

## What we deliberately skip

- **OpenTUI / React component e2e** — TUI is a wrapper; test command dispatch + transcript state.
- **Live Foundry in validate** — use scripted provider or event replay.
- **Full API e2e** — add WebApplicationFactory tests incrementally under L2 when needed.
