# behavior: agent-client/transcript-from-events

## Trigger

Replay a recorded `HarnessEvent[]` through the agent-client event reducer.

## Expected outcome

- Assistant message text appears in transcript.
- Turn id and idle status match the recording.

## Test tier

L1 — fixture replay from `tests/fixtures/harness-scenarios/greeting/events.jsonl`.

## Test file

`src/Orchestra.AgentClient/src/scenarios/transcript-replay.behavior.test.ts`

## Capturing fixtures

Copy from a local session:

```bash
cp ~/.orca/sessions/<session-id>/events.jsonl tests/fixtures/harness-scenarios/<name>/events.jsonl
```

Trim secrets and unrelated events before committing.
