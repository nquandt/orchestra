# Orchestra MVP — Active TODO

## Phase 1: Foundation ✅
- [x] Aspire AppHost created
- [x] API project (Orchestra.Api)
- [x] Processor project (Orchestra.Processor)
- [x] React SPA (Orchestra.Web) via Vite
- [x] ServiceDefaults wired up
- [x] All projects building and running via Aspire

## Phase 2: Domain Model & Database ✅
- [x] Shared library project (Orchestra.Shared) for domain types
- [x] Job entity (id, status, repo, branch, task, model, timestamps)
- [x] Task entity (AgentTask)
- [x] Project entity
- [x] EF Core DbContext + SQLite (local dev)
- [x] Auto-create DB on startup

## Phase 3: Worker Image ✅
- [x] Dockerfile: node:24 + pi + @nquandt/pi-azure-foundry
- [x] entrypoint.sh: clone repo → configure pi-azure-foundry → start shim
- [x] WebSocket shim (shim.js) with auth
- [x] Image builds and runs correctly
- [x] pi-azure-foundry loads and discovers Foundry deployments

## Phase 4: API Endpoints ✅
- [x] POST /api/jobs — create job + provision worker container
- [x] GET /api/jobs — list jobs
- [x] GET /api/jobs/{id} — job detail + status
- [x] DELETE /api/jobs/{id} — cancel + cleanup container
- [x] GET /api/jobs/{id}/events — SSE stream of RPC events
- [x] POST /api/jobs/{id}/hitl/respond — relay human input to agent
- [x] GET /api/models — list available Foundry models
- [x] GET/POST /api/projects
- [x] GET /api/health

## Phase 5: Sandbox/Container Service ✅
- [x] ISandboxService interface
- [x] DockerSandboxService (local dev — runs worker image via Docker)
- [x] RPC bridge with multi-subscriber event broadcasting
- [x] Event forwarding: worker → WebSocket → Channel → SSE to frontend
- [x] Secret-based auth between orchestrator and shim
- [x] Auto-complete: monitor agent_end/pi_exit → mark job Completed
- [x] Auto-cleanup: delete container on job completion

## Phase 6: Frontend ✅
- [x] App shell with nav
- [x] Dashboard page (job list with status badges)
- [x] New Job form (repo URL + branch + task + model picker)
- [x] Job View page (streaming output, tool indicators)
- [x] HITL dialog widgets (confirm, select, input)
- [x] Cancel button
- [x] SSE client for real-time event streaming
- [x] Raw events viewer (collapsible)
- [x] SPA served as static files from API (no separate frontend server)

## Phase 7: Integration ✅
- [x] End-to-end: submit job → worker starts → pi runs → events stream → job completes
- [x] Azure AI Foundry working via API key (local) and managed identity (cloud)
- [x] Cloudflare tunnel for public access
- [x] Git repo set up (github.com/nquandt/orchestra)
- [x] AGENT.md and DEVELOPMENT.md

## Phase 8: Cloud Deployment ✅
- [x] Create dedicated Azure resource group
- [x] Aspire publish config targeting ACA
- [x] Azure SQL provisioned
- [x] Service Bus provisioned
- [x] SPA embedded in API publish output
- [x] Deployed and accessible at public URL
- [ ] Create dedicated Foundry resource + deploy model
- [ ] Create dedicated ACA sandbox group with system MI
- [ ] Grant sandbox MI → Foundry RBAC
- [ ] AcaSandboxService implementation
- [ ] Push worker image to ACR
- [ ] Environment-based config (Docker vs ACA sandbox toggle)

## Phase 8.5: Git & Credentials 🟡 ← CURRENT
- [ ] Git credential system (ADO PAT, GitHub PAT, extensible)
- [ ] Secure credential injection into worker containers
- [ ] ADO PAT configuration in API settings / .env
- [ ] GitHub PAT support (future)
- [ ] "Open Pull Request" button on job view (ADO API)
- [x] Auto-create branch per job: `orchestra/<jobId>` + auto-push on completion

## Phase 8.7: EDA Event Streaming ✅
- [x] JobEvent entity + SQL table
- [x] RpcBridgeService: persist events to SQL + publish to Service Bus (drop in-memory channels)
- [x] SSE endpoint: SQL polling — replays history, no 404 on reconnect, survives restarts
- [x] Processor: subscribe to Service Bus, handle agent_end/pi_exit (job lifecycle)
- [x] Background task: removed inline monitoring loop
- [x] Wire Service Bus in Processor via AddAzureServiceBusClient
- [ ] Fix RPC event parsing in frontend (assistantMessageEvent structure)
- [ ] Chat-style message feed (user prompt → agent response → tool calls)
- [ ] Tool call display (name, args, output)
- [ ] File diff preview for edit tool calls
- [ ] Streaming text with cursor indicator

## Phase 9: Task System
- [ ] Task API endpoints (CRUD + status transitions)
- [ ] Task board UI (kanban view)
- [ ] Scheduler in Processor (poll ready tasks, provision sandboxes)
- [ ] Agent task skill (pi skill so agents can create/update tasks)

## Phase 9: Task System & CLI
- [ ] Task API endpoints (CRUD + status transitions + complete/fail)
- [ ] `orca` CLI (Node.js) — task create/complete/fail, job list, git push/pr, whoami
- [ ] Install `orca` in worker Docker image
- [ ] Pi skill documenting `orca` usage
- [x] Inject ORCA_API_URL + ORCA_TOKEN into sandbox env
- [ ] PR creation endpoint (POST /api/jobs/{id}/pr)
- [ ] Scheduler in Processor (poll ready tasks, provision sandboxes)
- [ ] End-to-end: agent spawns subtasks via `orca task create`

## Phase 10: Polish & Hardening
- [ ] Refactor off EF Core → Dapper for SQL access + DbUp for migrations
- [ ] Pause/resume endpoints (snapshot sandbox)
- [ ] Error handling UI (failed jobs, agent crashes)
- [ ] ADO repo browser (replace manual URL input)
- [ ] Entra ID login (MSAL)
- [ ] Role-based agent execution

## Phase 10: TypeScript SDK Worker + Events Feed 🟡
- [ ] worker.ts (Bun): pi SDK + Service Bus publisher + job-commands subscriber
- [ ] Remove shim.js, RpcBridgeService, WebSocket connection management
- [ ] job-commands queue in AppHost + AcaSandboxService injects SB connection
- [ ] POST /api/jobs/{id}/steer endpoint
- [ ] Synthetic job lifecycle events (job.created, job.running, etc.) to JobEvents
- [ ] GET /api/events + GET /api/events/stream endpoints
- [ ] EventsFeed.tsx page (global activity log, live, filterable)
- [ ] Add Events tab to App.tsx nav

## Phase 11: Lifecycle & Continuations
- [x] Processor: delete sandbox on job completion (call AcaSandboxService.DeleteAsync)
- [ ] Sandbox cleanup on job failure/cancel
- [ ] Continuation jobs: load previous session messages from DB
- [ ] `gpt-5.4-nano` fix: wait for pi SDK update that supports max_completion_tokens, or patch
