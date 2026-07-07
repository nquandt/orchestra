# behavior: harness/scripted-turn

## Trigger

Harness runs with `AgentHarnessOptions.modelProvider` set to a `ScriptedProvider`.

## Expected outcome

- Emits `harness.started`.
- Streams assistant text deltas.
- Ends with `agent_end` (no error).

## Test tier

L1 — in-process harness sink + scripted provider (no Foundry, no worker).

## Test file

`src/Orchestra.Harness/src/scenarios/scripted-harness.behavior.test.ts`
