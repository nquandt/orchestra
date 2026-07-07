# behavior: tui/slash-model

## Trigger

User runs `/model <deployment-id>` in the agent TUI.

## Expected outcome

- Requires an active session.
- Calls `session.setModel(id)` and shows `Switched to <label>` in the notice.
- `/model` with no args shows usage text.

## Test tier

L1 — TUI command dispatch with stub session.

## Test file

`src/Orchestra.Cli/src/agent-tui/behaviors/slash-model.behavior.test.ts`
