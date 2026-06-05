# TypeScript SDK Worker — Architecture

## Why

The current worker uses `pi --mode rpc` + a WebSocket shim + `RpcBridgeService` in the API. This creates:
- Fragile WebSocket connections the API must maintain
- Complex bridge code that breaks on reconnect
- `pi exited code 1` failures with no visible stderr
- API must stay "connected" to each running sandbox

## New Architecture

```
┌─────────────────────────────────────────────────────┐
│  ACA Sandbox (Worker)                                │
│                                                      │
│  worker.ts (Bun)                                     │
│   ├── createAgentSession() from pi SDK               │
│   ├── session.subscribe() → publishes to SB          │
│   ├── Subscribes to job-commands-{jobId} queue       │
│   │    └── steer/cancel/hitl → session.steer() etc  │
│   └── session.prompt(jobPrompt) → runs agent         │
└─────────────────────────────────────────────────────┘
           │ job-events                ▲ job-commands-{id}
           ▼                           │
┌────────────────────────────────────────────────────┐
│  Azure Service Bus                                  │
│   Topics: job-events, job-commands                  │
└────────────────────────────────────────────────────┘
           │                           │
    Processor                        API
    (stores events               (sends steer/
     to SQL, marks                cancel/hitl
     job done)                    commands)
           │
    JobEvents table
           │
    SSE endpoint
    (SQL polling)
           │
    Frontend
```

## Worker Script (worker.ts)

```typescript
import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { ServiceBusClient } from "@azure/service-bus";

const jobId = process.env.JOB_ID!;
const prompt = process.env.JOB_PROMPT!;
const sbConn = process.env.SERVICE_BUS_CONNECTION!;
const sbQueue = "job-events";
const cmdQueue = `job-commands-${jobId}`;

const sbClient = new ServiceBusClient(sbConn);
const sender = sbClient.createSender(sbQueue);

// Publish event to Service Bus
async function emit(eventType: string, data: any) {
  await sender.sendMessages({
    body: JSON.stringify({ jobId, eventType, data: JSON.stringify(data) }),
    sessionId: jobId,
  });
}

// Create pi session (pi-azure-foundry extension auto-registers models)
const { session } = await createAgentSession({
  sessionManager: SessionManager.inMemory(),
  cwd: "/workspace",
});

// Forward all pi events to Service Bus
session.subscribe(async (event) => {
  await emit(event.type, event);
});

// Listen for commands from the API (steer, cancel, hitl)
const receiver = sbClient.createReceiver(cmdQueue);
receiver.subscribe({
  processMessage: async (msg) => {
    const cmd = JSON.parse(msg.body);
    switch (cmd.type) {
      case "steer":     await session.steer(cmd.text); break;
      case "follow_up": await session.followUp(cmd.text); break;
      case "cancel":    await session.abort(); break;
      // HITL responses handled via extension UI protocol
    }
    await receiver.completeMessage(msg);
  },
  processError: async (err) => console.error("cmd error:", err),
});

// Run the agent
await session.prompt(prompt);

// Cleanup
await receiver.close();
await sender.close();
await sbClient.close();
process.exit(0);
```

## Service Bus Topics/Queues

| Name | Direction | Publisher | Subscriber |
|------|-----------|-----------|------------|
| `job-events` | Worker → System | Worker SDK | Processor (persist+lifecycle), SSE (stream) |
| `job-commands` | System → Worker | API | Worker (per-job subscription) |

**job-commands message format:**
```json
{ "jobId": "abc123", "type": "steer", "text": "Focus on the login flow" }
{ "jobId": "abc123", "type": "cancel" }
{ "jobId": "abc123", "type": "hitl_respond", "requestId": "...", "value": true }
```

## What Gets Removed

- `src/Orchestra.Worker/shim.js` — gone
- `src/Orchestra.Api/Services/RpcBridgeService.cs` — gone
- `POST /api/jobs/{id}/hitl/respond` — replaced with SB command publish
- WebSocket connection management — gone
- `agent_log` stderr forwarding hack — gone (SDK surfaces all stderr as events)

## What Gets Added

- `src/Orchestra.Worker/worker.ts` — Bun TypeScript entry point
- `src/Orchestra.Worker/package.json` — updated with `@azure/service-bus`
- `POST /api/jobs/{id}/steer` — sends steer command to job-commands queue
- `POST /api/jobs/{id}/cancel` (already exists as DELETE, keeps working)
- `job-commands` Service Bus queue (add to AppHost)

## HITL Flow (New)

Old: `API ←WebSocket→ Worker`
New: `API → SB job-commands → Worker → session responds via SDK`

The pi SDK surfaces extension UI requests as events (`extension_ui_request`). The worker publishes these to `job-events`. The API/frontend displays the prompt. User responds → API publishes to `job-commands` with `hitl_respond`. Worker receives, routes to session.

## Environment Variables (Worker)

| Var | Description |
|-----|-------------|
| `JOB_ID` | Job ID for correlation |
| `JOB_PROMPT` | The initial prompt to run |
| `SERVICE_BUS_CONNECTION` | Azure Service Bus connection string |
| `REPO_URL` | Git repo to clone |
| `REPO_BRANCH` | Branch to check out |
| `ADO_PAT` / `GITHUB_PAT` | Git credentials |
| `FOUNDRY_RESOURCE_ID` | Azure AI Foundry resource |
| `FOUNDRY_PROJECT_ID` | Foundry project |
| `FOUNDRY_AUTH_TYPE` | `api-key` or `azure-identity` |
| `FOUNDRY_API_KEY` | API key (when not using MI) |

## Sandbox Provisioning Changes

`AcaSandboxService.ProvisionAsync` changes:
- Add `JOB_PROMPT` env var
- Add `SERVICE_BUS_CONNECTION` env var (from config)
- Remove `SHIM_SECRET`, `SHIM_PORT`
- No port exposure needed (no WebSocket server)
- `entrypoint.sh` runs `bun worker.ts` instead of `node shim.js`

## Open Questions

| # | Question |
|---|---------|
| WQ-01 | Should `job-commands` be a Service Bus queue or session-aware topic? Queue-per-job is cleaner but creates many queues. Session-enabled queue on a shared queue filters by `sessionId=jobId`. |
| WQ-02 | pi SDK extension loading in Bun — does `pi-azure-foundry` work without the global `pi` CLI install? Test in spike. |
| WQ-03 | Session ID for SB commands — does Bun+ServiceBus support session receivers? |
