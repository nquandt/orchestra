# behavior: tui/slash-commit

## Trigger

User runs `/commit` (or `/commit q`, `/commitf`) in the agent TUI.

## Expected outcome

### Preflight validation

- When `.orchestra/pipeline.yaml` exists, runs `runPipeline({ workflow: "validate", context: "sandbox" })` before staging/committing.
- Pipeline step output is streamed into the transcript via `ValidateTuiLogger` (same as `/validate`).
- When no pipeline file exists, logs a skip message in the transcript and continues.

### Success path

- Stages changes and commits with an AI-generated or quick heuristic message.
- Full commit SHA prefix and message are appended to the transcript log stream.
- Notice shows `Committed · <sha-prefix>`.

### Failure path (validation)

- Transcript logs failed step output.
- Error area shows the pipeline failure message.
- Commit is not attempted.

## Test tier

L1 — TUI command dispatch with mocked `@orchestra/pipeline` and `commitFromTui`.

## Test file

`src/Orchestra.Cli/src/agent-tui/behaviors/slash-commit.behavior.test.ts`
