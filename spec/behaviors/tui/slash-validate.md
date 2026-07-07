# behavior: tui/slash-validate

## Trigger

User runs `/validate` in the agent TUI.

## Expected outcome

### Success path

- Calls `runPipeline({ workflow: "validate", context: "sandbox", repoDir: cwd })`.
- Pipeline step output is streamed into the transcript via `ValidateTuiLogger`.
- Notice shows the pipeline success message.
- No error is set.

### Failure path (active session)

- Transcript logs failed step output.
- Error area shows the pipeline failure message.
- Notice: `Validation failed — sent resolve prompt to agent`.
- Active session receives a follow-up prompt built by `buildValidateResolvePrompt` (includes session goal, failed step, stderr).

### Failure path (no session)

- Notice: `Validation failed — no active session to auto-resolve`.

## Test tier

L1 — TUI command dispatch with mocked `@orchestra/pipeline`.

## Test file

`src/Orchestra.Cli/src/agent-tui/behaviors/slash-validate.behavior.test.ts`
