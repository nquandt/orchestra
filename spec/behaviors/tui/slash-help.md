# behavior: tui/slash-help

## Trigger

User runs `/help` in the agent TUI.

## Expected outcome

- Command is handled (not passed through as chat).
- Notice area shows `TUI_HELP_TEXT` (full slash-command reference).
- No error is set.

Plain text without a leading `/` returns `not_a_command`.

## Test tier

L1 — TUI command dispatch with mocked session deps.

## Test file

`src/Orchestra.Cli/src/agent-tui/behaviors/slash-help.behavior.test.ts`
