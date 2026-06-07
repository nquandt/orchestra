# Orchestra — Agent Handoff

## What Is This

Orchestra is an always-on, cloud-hosted agent orchestration platform built on Azure Container Apps Sandboxes. It wraps the [pi](https://pi.dev) coding agent harness, uses Azure AI Foundry for models, and exposes a web UI for launching, observing, and collaborating with coding agents.

**Live URL:** https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io

## Current State

The core loop is working end-to-end:
1. User logs in (Entra MSAL auth)
2. Submits a job (repo URL + prompt + model + git credential)
3. API provisions an ACA Sandbox with pi + pi-azure-foundry worker image
4. Worker runs the prompt via pi SDK → publishes events to Service Bus
5. Processor consumes events → persists to SQL JobEvents table + marks job complete
6. Frontend fetches history from DB + subscribes to SSE for live updates
7. Job view shows chat feed with assistant response

## Key Repos & Resources

- **GitHub:** https://github.com/nquandt/orchestra
- **Subscription:** `32eb45e9-dda3-45f8-9574-c6f85cafee1a` (Visual Studio Enterprise - Quandt)
- **Resource Group:** `rg-orchestra-v2` (centralus)
- **ACA API URL:** `https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io`
- **Aspire Dashboard:** `https://aspire-dashboard.ext.whitesand-cfabba7d.centralus.azurecontainerapps.io`
- **Sandbox Group:** `orchestra-sandbox-group` in `rg-orchestra-v2`
- **Foundry:** `orchestra-project` / project `orchestra-project` in `rg-orchestra-v2`
- **Key Vault:** `keyvault-maylu52wmwjps`
- **ACR:** `acrmaylu52wmwjps.azurecr.io`
- **Service Bus:** `messaging-maylu52wmwjps`

## Deploy Commands

```bash
./deploy.sh --api        # build + push API image (Dockerfile with aca CLI)
./deploy.sh --processor  # build + push Processor image (aca CLI for sandbox cleanup)
./deploy.sh --worker     # build linux/amd64 worker, push to ACR, update sandbox disk image
./deploy.sh --infra      # deploy Bicep (sandbox group, RBAC)
```

**Important:** `az account set --subscription 32eb45e9-dda3-45f8-9574-c6f85cafee1a` before any Azure commands.

## Active Issues / TODO

### High Priority
- [x] **Job header shows wrong model** — worker now honors `JOB_MODEL` env var; `worker.started` emits resolved model; Processor persists `Job.Model` from `worker.started`/`assistant_message` events.
- [x] **Worker ORCA_TOKEN injection** — `AcaSandboxService` acquires API token via `DefaultAzureCredential` and injects `ORCA_TOKEN`, `ORCA_API_URL`, `ORCA_JOB_ID` at provisioning. **Requires Entra:** `./deploy.sh --entra` assigns `Orchestra.Worker` app role to API MI (managed identities cannot be added to Expose API → Authorized clients).
- [x] **Sandbox cleanup** — Processor registers `AcaSandboxService`, calls `DeleteAsync` on job completion/failure. Deploy via `./deploy.sh --processor` (custom Dockerfile with aca CLI).
- [ ] **gpt-5.4-nano broken** — returns empty response due to `max_tokens` vs `max_completion_tokens` mismatch in pi SDK 0.78.1. Worker now honors submitted model, but fix still needed in `@nquandt/pi-azure-foundry` (`compat.maxTokensField: "max_completion_tokens"`).

### Medium Priority
- [ ] **Task system** — `AgentTask` entity exists, 7 CRUD endpoints exist, Task Board UI exists, but the Processor scheduler (auto-picking up `Ready` tasks and provisioning sandboxes) is not implemented.
- [ ] **`orca` CLI task commands** — ORCA_TOKEN is now injected; verify end-to-end after Entra MI authorization is configured.
- [ ] **Sandbox auto-suspend policy** — currently 600s (10min). Should be configurable per job. Long-running jobs will suspend mid-work.
- [x] **Processor sandbox cleanup** — implemented in `Orchestra.Processor/Program.cs`.
- [ ] **CORS** — currently `AllowAnyOrigin()`. Should be locked to ACA hostname.

### Low Priority
- [ ] **Token expiry on long SSE** — access tokens expire in 1hr; EventSource doesn't re-acquire. Fine for now.
- [x] **Job branch + auto-push** — `entrypoint.sh` refreshes pre-existing `/workspace`, creates `orchestra/<jobId>`; `worker.mjs` commits and pushes on completion (emits `git.branch-pushed`). Redeploy worker disk image to pick up.

## Architecture Quick Reference

```
Browser (MSAL auth)
  → GET /api/events?jobId=X  (history from SQL)
  → GET /api/jobs/{id}/events?since=<lastId>  (SSE, new events only)

API (ASP.NET Core, custom Dockerfile with aca CLI)
  → AcaSandboxService.ProvisionAsync()
      → aca sandbox create --disk-id <workerDiskId>
      → aca sandbox exec ... "nohup /opt/orchestra/entrypoint.sh"
  → env vars injected: JOB_ID, JOB_PROMPT, SERVICE_BUS_CONNECTION,
      FOUNDRY_RESOURCE_ID, FOUNDRY_PROJECT_ID, FOUNDRY_AUTH_TYPE,
      FOUNDRY_API_KEY (from KV), ADO_PAT/GITHUB_PAT (from KV),
      ACA_* config vars, AZURE_CLIENT_ID (worker MI)

Worker Sandbox (ubuntu disk image with pi pre-installed)
  → entrypoint.sh: git clone → pi-azure-foundry config → node worker.mjs
  → worker.mjs: pi SDK session → buffers events → publishes to Service Bus
      Emits: worker.started, assistant_message, tool_call, agent_end, worker.completed

Processor (BackgroundService)
  → Subscribes to Service Bus "job-events"
  → Persists ALL events to JobEvents SQL table
  → On agent_end/worker.completed → marks Job.Status = Completed
  → On worker_error/shim_event → marks Job.Status = Failed

Frontend (React SPA + MSAL)
  → On JobView load: fetchEvents() → history
  → subscribeToEvents(?since=lastId) → SSE for new events only
  → assembleMessages() via useMemo over rawEvents[]
```

## Key Files

| File | Purpose |
|------|---------|
| `src/Orchestra.Shared/Services/AcaSandboxService.cs` | Provisions ACA sandboxes via aca CLI; injects JOB_MODEL + ORCA_TOKEN |
| `src/Orchestra.Api/Services/CredentialService.cs` | Loads git credentials from Key Vault |
| `src/Orchestra.Api/Program.cs` | All API endpoints, auth, SSE, DI |
| `src/Orchestra.Worker/worker.mjs` | pi SDK worker — buffers events, publishes to SB |
| `src/Orchestra.Worker/entrypoint.sh` | Sandbox startup: clone, configure, start worker |
| `src/Orchestra.Worker/Dockerfile` | Builds linux/amd64 worker image |
| `src/Orchestra.Processor/Program.cs` | SB subscriber, persists events, marks jobs done, deletes sandboxes |
| `src/Orchestra.Processor/Dockerfile` | Processor image with aca CLI for sandbox cleanup |
| `src/Orchestra.Web/src/pages/JobView.tsx` | Chat feed, event assembler |
| `src/Orchestra.Web/src/services/api.ts` | API client, MSAL token, SSE subscription |
| `deploy.sh` | Full deploy script |
| `infra/custom.bicep` | Custom Azure resources (sandbox group, RBAC) |
| `spec/` | Full architecture specs, ADRs, decisions |

## Known Gotchas

1. **Always build worker with `--no-cache`** — npm layers cache and miss package updates
2. **Worker disk image must be linux/amd64** — ACA sandboxes are x64 only
3. **SB local auth must be enabled** — `disableLocalAuth: false` in `infra/messaging/messaging.module.bicep`. If it gets re-disabled by azd, workers can't connect.
4. **ACA sandbox IMDS returns 500** — sandbox MI can't get tokens via IMDS (preview limitation). Using Foundry API key from Key Vault instead. See ADR-07 in `spec/decisions.md`.
5. **pi SDK model selection** — must call `session.setModel()` after `createAgentSession()` to pick `azure-foundry/gpt-4o`. Without it, pi auto-selects github-copilot models if available locally.
6. **azd deploy wipes custom env vars** — env vars set via `az containerapp update` get wiped. Always use `AppHost.cs .WithEnvironment()` so azd manages them.
7. **Sandbox worker startup (ADR-08)** — `aca sandbox create --entrypoint` is ignored; worker Dockerfile has no `ENTRYPOINT`. Start worker only via `aca sandbox exec … entrypoint.sh` (cloud) or `docker run … entrypoint.sh` (local). See `spec/decisions.md` ADR-08.
