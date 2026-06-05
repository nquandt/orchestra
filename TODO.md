# Orchestra MVP — Active TODO

## Phase 1: Foundation ✅
- [x] Aspire AppHost created
- [x] API project (Orchestra.Api)
- [x] Processor project (Orchestra.Processor)
- [x] React SPA (Orchestra.Web) via Vite
- [x] ServiceDefaults wired up
- [x] All projects building and running

## Phase 2: Domain Model & Database ✅
- [x] Shared library project (Orchestra.Shared) for domain types
- [x] Job entity (id, status, repo, branch, task, model, timestamps)
- [x] Task entity (AgentTask)
- [x] Project entity
- [x] EF Core DbContext + SQLite (local dev)
- [x] Auto-create DB on startup

## Phase 3: Worker Image ✅
- [x] Dockerfile: node:24 + pi + @nquandt/pi-azure-foundry
- [x] entrypoint.sh: clone repo → start pi RPC
- [x] WebSocket shim (shim.js)
- [x] Image builds and runs correctly
- [x] Shim accepts WebSocket connections with auth

## Phase 4: API Endpoints ✅
- [x] POST /api/jobs — create a job (provisions worker container)
- [x] GET /api/jobs — list jobs
- [x] GET /api/jobs/{id} — job detail + status
- [x] DELETE /api/jobs/{id} — cancel + cleanup
- [x] GET /api/jobs/{id}/events — SSE stream of RPC events
- [x] POST /api/jobs/{id}/hitl/respond — send HITL response to agent
- [x] GET /api/models — list available models
- [x] GET /api/projects + POST /api/projects
- [ ] POST /api/jobs/{id}/pause — pause/stop worker
- [ ] POST /api/jobs/{id}/resume — resume worker

## Phase 5: Sandbox/Container Service ✅
- [x] ISandboxService interface
- [x] DockerSandboxService (local dev — runs worker image via Docker)
- [x] RPC bridge: WebSocket client connecting to worker shim
- [x] Event forwarding: worker events → SSE to frontend
- [x] Secret-based auth between orchestrator and shim
- [ ] HITL relay: frontend response → API → worker RPC stdin (wired but untested)

## Phase 6: Frontend Shell 🟡
- [x] Layout / nav shell
- [x] Dashboard page (job list with status badges)
- [x] New Job form (repo URL + branch + task description + model picker)
- [x] Job View page (streaming output, tool call panel)
- [x] HITL dialog widgets (confirm, select, input)
- [x] Pause / Resume / Cancel buttons
- [x] SSE client for real-time event streaming
- [ ] Verify frontend works end-to-end with live agent output

## Phase 7: Integration & Polish 🟡
- [x] End-to-end: submit job → worker starts → RPC connected → events flow through SSE
- [ ] Test with actual LLM (need API key or Foundry MI passed to container)
- [ ] Error handling (failed sandbox, agent crash)
- [ ] Job cleanup on cancel/complete (container deletion)
- [ ] Fix Aspire AppHost DCP crash (or use direct dotnet run for now)

## Known Issues
- Aspire `aspire start` DCP crashes ("Watch task terminated unexpectedly") — works with `dotnet run` directly
- pi needs an API key (ANTHROPIC_API_KEY or similar) or Foundry MI to actually complete prompts
- Worker `rm -rf /workspace/.pi` is a hack — need better project-level extension isolation

## How to run (current state)
```bash
# Terminal 1: API
cd src/Orchestra.Api && dotnet run --urls "http://localhost:5013"

# Terminal 2: Frontend
cd src/Orchestra.Web && npm run dev -- --port 5173

# Browser: http://localhost:5173

# To test with an actual model, set ANTHROPIC_API_KEY env var before starting API
# (it gets passed through to worker containers)
```
