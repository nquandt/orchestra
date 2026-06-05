# Worker SDK Implementation — Output

## Summary

Replaced the WebSocket shim + RpcBridgeService with a clean TypeScript SDK worker.

## What Was Built

### `worker.ts` (Bun TypeScript)
- Reads JOB_ID, JOB_PROMPT (or JOB_PROMPT_FILE for large prompts), SERVICE_BUS_CONNECTION
- Creates pi agent session via `createAgentSession({ sessionManager: SessionManager.inMemory(), cwd: '/workspace' })`
- `session.subscribe()` → publishes all events to Service Bus `job-events` queue
- Subscribes to `job-commands` queue, filters by `applicationProperties.jobId`
- Routes commands to `session.steer()`, `session.followUp()`, `session.abort()`
- Calls `session.prompt(prompt)` to run the agent
- On completion: closes SB connections, exits 0
- On error: emits `worker.error` + `shim_event(pi_exit, code=1)` for Processor compatibility

### Architecture Change
```
Before: pi (RPC) ←WebSocket→ shim ←WebSocket→ API RpcBridgeService → SB
After:  pi SDK (in-process) → SB directly
```

### Key Decisions
- **Large prompts**: If JOB_PROMPT > 1000 chars, entrypoint.sh writes to /tmp/job_prompt.txt and sets JOB_PROMPT_FILE instead (avoids env var size limits)
- **job-commands filtering**: Uses `applicationProperties.jobId` instead of SB sessions (sessions require Premium tier)
- **Port exposure removed**: No WebSocket server, no port to expose
- **shim_event emitted on error**: Keeps Processor compatibility (it watches for `shim_event.pi_exit`)

### Open Questions (from spec/worker-sdk.md)
- **WQ-02** (pi SDK + Bun): Needs runtime testing in a sandbox — pi-azure-foundry extension loading with Bun untested
- **WQ-03** (session receiver): Used property filter instead of session receiver to avoid Premium SB requirement

## Validation
- `dotnet build`: ✅ 0 errors, 0 warnings
- Worker TypeScript: syntactically correct, needs runtime spike to verify Bun + pi SDK compatibility

## Recommended Next Step
1. Run `./deploy.sh --worker` to rebuild worker image with Bun + worker.ts
2. Submit a test job and check Service Bus for events
3. If pi SDK loads correctly under Bun, full end-to-end should work
