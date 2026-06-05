# Progress

## TypeScript SDK Worker Implementation

### Status: ✅ Complete

### Files Changed
- `src/Orchestra.Worker/worker.ts` — NEW: Bun TypeScript worker using pi SDK + Service Bus
- `src/Orchestra.Worker/package.json` — Updated: added @azure/service-bus, kept ws for compat
- `src/Orchestra.Worker/Dockerfile` — Updated: added Bun install, copies worker.ts, removed shim, no EXPOSE 8765
- `src/Orchestra.Worker/entrypoint.sh` — Updated: runs `bun worker.ts`, handles large prompts via file
- `src/Orchestra.Api/Services/AcaSandboxService.cs` — Updated: removed shim env vars, added JOB_PROMPT + SERVICE_BUS_CONNECTION, removed port exposure
- `src/Orchestra.Api/Program.cs` — Updated: removed RpcBridgeService, steer uses SB, hitl stub 501
- `src/Orchestra.AppHost/AppHost.cs` — Updated: added job-commands queue
- `infra/messaging/messaging.module.bicep` — Updated: added job-commands queue resource

### Files Deleted
- `src/Orchestra.Api/Services/RpcBridgeService.cs` — removed
- `src/Orchestra.Worker/shim.js` — removed

### Build Status
- `dotnet build`: 0 errors, 0 warnings ✅
