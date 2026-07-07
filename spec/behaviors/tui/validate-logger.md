# behavior: tui/validate-logger

## Trigger

`/validate` (or direct use of `ValidateTuiLogger`) receives pipeline events.

## Expected outcome

- `pipeline.run.start` → transcript log `validate · starting…`
- Step start/end/output lines appear in transcript messages.
- Success → `validate passed (<duration>)`
- Failure report includes step stderr for resolve prompts.

## Test tier

L0 — pure logger/reducer (no TUI shell).

## Test file

`src/Orchestra.Cli/src/agent-tui/validate-tui.test.ts`
