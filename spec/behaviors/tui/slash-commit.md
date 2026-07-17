# behavior: tui/slash-commit

## Trigger

User runs `/commit` (or `/commit q`, `/commitf`) in the agent TUI. Operators may type `/commit no-validate` from the interactive input loop to skip pipeline preflight (not documented in `/help`, not available to agents or programmatic dispatch).

## Expected outcome

### Preflight validation

- When `.orchestra/pipeline.yaml` exists, runs `runPipeline({ workflow: "validate", context: "sandbox" })` before staging/committing.
- `/commit no-validate` skips all pipeline preflight (including `.orchestra/pipeline.yaml`) when `interactiveHuman` is set by the TUI input loop (`App.tsx`); goes straight to stage + commit message + `git commit`. Not listed in `/help` so agents do not learn the escape hatch.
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
