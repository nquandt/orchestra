# behavior: agent/grep-tool-loop

## Trigger

User prompt asks the agent to search a file; scripted model requests a `grep` tool call then a final text reply.

## Expected outcome

- Agent emits `tool_execution_start` for `grep`.
- Tool result contains the matched line.
- Turn completes with `agent_end` (no error).
- Two provider calls (tool step + final text).

## Test tier

L1 — `ScriptedProvider` + real grep tool on fixture workspace (`tests/fixtures/workspaces/grep-sample/`).

## Test file

`src/Orchestra.Agent/src/scenarios/grep-tool-loop.behavior.test.ts`
