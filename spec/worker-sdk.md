# SDK Worker — Architecture

> **Superseded, 2026-06-30:** the `pi` SDK (`@earendil-works/pi-coding-agent` +
> `@nquandt/pi-azure-foundry`) described throughout this doc has been replaced by a
> custom-built agent, `@orchestra/agent` (`src/Orchestra.Agent/`), for both the worker and
> the `orca agent` CLI command. Reason: pi's 429 handling from Azure AI Foundry was
> string-matched off an error message rather than the real HTTP status, and pi itself
> wasn't well-suited to Foundry's auth/endpoint shape. See `src/Orchestra.Agent/README.md`
> for the current design. The pi-specific content below (createAgentSession, extension_ui
> HITL, ModelRegistry) is historical.

> **Implemented as a Bun + TypeScript project under `src/Orchestra.Worker/src/`**
> (entry `src/index.ts`, run via `bun run src/index.ts` — no build step). The original
> single-file `worker.mjs` was split into focused modules (config, context, service-bus,
> git-handoff, hitl, stream-throttle, deliverables, turn-outcome, prompt-directives) plus
> a `bootstrap/` folder that absorbs the old `entrypoint.sh` setup. The code sample below
> is illustrative of the SDK shape — the live worker adds timeouts, auto-commit/push,
> handoff, auto-continue, and HITL handling on top.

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
│  worker.mjs (Node)                                   │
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

## Worker Script (worker.mjs — illustrative)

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

- `src/Orchestra.Worker/worker.mjs` — Node.js ESM entry point (run via `node worker.mjs`)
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
| `REPO_BRANCH` | Trunk branch (default `main`) |
| `ORCHESTRA_REPO_DIR` | Git clone path (default `/sandbox/repo`) |
| `ORCHESTRA_SCRATCH_DIR` | Platform scratch (default `/sandbox/.orchestra`) |
| `ORCHESTRA_BRANCH` | Work branch (`orchestra/<jobId>`) |
| `ADO_PAT` / `GITHUB_PAT` | Git credentials |
| `FOUNDRY_RESOURCE_ID` | Azure AI Foundry resource |
| `FOUNDRY_PROJECT_ID` | Foundry project |
| `FOUNDRY_AUTH_TYPE` | `api-key` or `azure-identity` |
| `FOUNDRY_API_KEY` | API key (when not using MI) |

## Git + Handoff (Worker)

- Pi `cwd` = `ORCHESTRA_REPO_DIR` — agents edit repo files only
- Worker auto-commits and pushes on `agent_end` / exit (see [events-and-git.md](events-and-git.md))
- Optional agent PR draft: `.orchestra/pr.md` (outside repo)
- Worker emits `job.handoff` + `worker.completed` with summary, diff stat, branch, commit SHA

## Sandbox Worker Startup

> **ADR-08** in [decisions.md](decisions.md) — full rationale.

ACA sandboxes boot idle (`sleep infinity`). The worker **does not** auto-start from the disk image. The orchestrator must invoke `entrypoint.sh` explicitly — exactly once per job.

### Cloud (`AcaSandboxService`)

```
aca sandbox create --disk-id <workerDiskId> --env …   # no --entrypoint
aca sandbox exec --id <sandboxId> -c "nohup /opt/orchestra/entrypoint.sh > /tmp/worker.log 2>&1 &"
```

- `--entrypoint` on `sandbox create` is **ignored** by ACA (do not use).
- Worker Dockerfile has **no `ENTRYPOINT`** (avoids double-start if ACA ever ran it alongside exec).

### Local (`DockerSandboxService`)

```
docker run -d … orchestra-worker /opt/orchestra/entrypoint.sh
```

### `entrypoint.sh` → `worker.mjs`

| Step | What happens |
|------|----------------|
| Lock | Second concurrent entrypoint exits 0 immediately |
| Git | Clone to `/tmp/orchestra-repo-staging`, mv → `/sandbox/repo`, branch `orchestra/<jobId>` |
| pi config | Foundry settings, `pi-azure-foundry` extension |
| Run | `node /opt/orchestra/worker.mjs` — pi SDK session, Service Bus publish/subscribe |
| Failure | `emit-failure.mjs` reports `worker.error` before exit (clone / prep errors) |

### Env vars injected at provision time

`AcaSandboxService` / `DockerSandboxService` set:
- `JOB_ID`, `JOB_MODEL`, `JOB_PROMPT`, `SERVICE_BUS_CONNECTION`
- `REPO_URL`, `REPO_BRANCH`, `ADO_PAT` / `GITHUB_PAT`
- `FOUNDRY_*`, `ORCHESTRA_AUTONOMOUS`, idle timeout vars
- `ORCA_API_URL`, `ORCA_TOKEN` (when configured)

No `SHIM_SECRET` / `SHIM_PORT` — WebSocket shim removed; worker uses Service Bus only.

## Open Questions

| # | Question |
|---|---------|
| WQ-01 | Should `job-commands` be a Service Bus queue or session-aware topic? Currently a single shared queue filtered by `applicationProperties.jobId` (each worker abandons non-matching messages) — does not scale to many concurrent workers. Session-aware routing needs SB Premium. |
| WQ-02 | ~~pi SDK extension loading in Bun~~ — resolved: worker runs under **Node.js** (`worker.mjs`); `pi-azure-foundry` loads via `settings.json` `packages`. |
| WQ-03 | ~~Session ID for SB commands under Bun~~ — resolved: Node + ServiceBus; uses a non-session receiver with `jobId` property filter (session receivers require SB Premium). |

---

## Sandbox Lifecycle & Continuations

### Auto-shutdown
ACA sandboxes auto-suspend after `autoSuspendPolicy.interval` seconds (default 600s = 10min).
On `agent_end` / `worker.completed`, the worker process exits and the sandbox becomes idle → auto-suspends.
The Processor marks the job Completed and should call `DeleteAsync` to fully clean up.

### Explicit cleanup
- `agent_end` or `worker.completed` → Processor marks job Complete, deletes sandbox (via aca CLI)
- `worker.error` / `shim_event(pi_exit, code≠0)` → Processor marks job Failed, deletes sandbox
- User cancels → API marks job Cancelled, deletes sandbox

### Continuations (resuming a conversation)
Two patterns:
1. **Same sandbox, same session** — sandbox is still suspended (not deleted), worker still in memory.
   Send a new prompt via `job-commands` queue `{ type: "follow_up", text: "..." }`.
   The worker queues it and continues the conversation with `session.prompt()` once the agent is idle.
   (Note: `session.followUp()` only delivers to a *streaming* agent; after `agent_end` the worker
   must use `session.prompt()` to start a new turn — see worker.mjs idle loop.)
   
2. **New sandbox, continued session** — job completed, sandbox deleted.
   Create a new job with `parentJobId` pointing to the previous job.
   Worker loads the previous session's messages from the DB (`JobEvent.data` for `message_start`/`message_end`)
   and passes them to `createAgentSession({ messages: previousMessages })`.

### Auto-idle settings (current)
```js
lifecycle: {
  autoSuspendPolicy: {
    enabled: true,
    interval: 600,  // 10 min idle → suspend (not delete)
    mode: "Memory"  // Memory = suspend to memory (fast resume)
  }
}
```

For long-running background agents that should keep working:
- Set `interval` higher (e.g. 3600 for 1hr)
- Or disable `autoSuspendPolicy` entirely

For quick jobs (< 5min):
- Default 10min is fine — sandbox suspends, then Processor deletes after job completion
