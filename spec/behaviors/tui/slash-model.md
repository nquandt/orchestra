# behavior: tui/slash-model

## Trigger

User runs `/model <deployment-id | agent-id>` in the agent TUI.

## Expected outcome

- Requires an active session.
- Calls `session.setModel(id)` and shows `Switched to <label>` in the notice. `id` is resolved against agent definitions first, then raw deployments (spec/openspecs/agent-definitions.md) — one namespace, no separate command.
- Selecting an agent definition switches both model and system prompt atomically; the label includes the agent's name.
- `/model` with no args shows usage text mentioning both deployments and agent definitions.
- `/models` lists both available deployments and discovered agent definitions (`session.listAgentDefinitions()`).

## Test tier

L1 — TUI command dispatch with stub session.

## Test file

`src/Orchestra.Cli/src/agent-tui/behaviors/slash-model.behavior.test.ts`
