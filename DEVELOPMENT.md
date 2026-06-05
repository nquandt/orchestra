# Development Guide

## Prerequisites

- .NET 10 SDK
- Node.js 24+
- Docker Desktop (for worker containers)
- `cloudflared` (for public tunnel, optional): `brew install cloudflared`
- `aca` CLI (for Azure sandbox testing, optional)

## Project Layout

```
src/
├── Orchestra.AppHost/       ← Aspire orchestrator (single entry point)
├── Orchestra.Api/           ← ASP.NET Core API + serves React SPA static files
├── Orchestra.Processor/     ← Background worker service (scheduler, events)
├── Orchestra.Shared/        ← Domain models + EF Core DbContext (SQLite local)
├── Orchestra.Web/           ← React SPA (Vite + TypeScript)
└── Orchestra.Worker/        ← Docker image: pi + pi-azure-foundry + WebSocket shim
```

## Quick Start

### 1. Build the worker Docker image (one-time, or after Worker changes)

```bash
cd src/Orchestra.Worker
docker build -t orchestra-worker .
```

### 2. Start the application

```bash
# From repo root
dotnet run --project src/Orchestra.AppHost
```

This starts:
- **API** on http://localhost:5013 (serves both the React SPA and API endpoints)
- **Processor** (background service)
- **Aspire Dashboard** on https://localhost:17096

### 3. Access the app

Open http://localhost:5013 in your browser.

### 4. (Optional) Expose publicly via Cloudflare Tunnel

```bash
cloudflared tunnel --no-autoupdate --url http://127.0.0.1:5013
```

Gives you a public `https://<random>.trycloudflare.com` URL. Share with anyone.

---

## Development Workflow

### After changing API or Processor code

```bash
# Kill the running AppHost (Ctrl+C or pkill)
# Restart:
dotnet run --project src/Orchestra.AppHost
```

### After changing React frontend code

```bash
# Rebuild the SPA
cd src/Orchestra.Web
npm run build

# Restart the AppHost (it serves from dist/)
cd ../..
dotnet run --project src/Orchestra.AppHost
```

### After changing the Worker image (shim, entrypoint, Dockerfile)

```bash
cd src/Orchestra.Worker
docker build -t orchestra-worker .
# No AppHost restart needed — new jobs will use the updated image
```

### Hot-reload frontend (rapid dev mode)

For rapid frontend iteration without rebuilding:

```bash
# Terminal 1: API
cd src/Orchestra.Api && dotnet run --urls "http://localhost:5013"

# Terminal 2: Vite dev server with hot reload
cd src/Orchestra.Web && npm run dev -- --port 5173 --host
```

Then access http://localhost:5173 (Vite proxies `/api` to the API).

---

## Configuration

### `.env` file (repo root, gitignored)

Required for local dev — provides Azure AI Foundry credentials since Docker containers can't use managed identity.

```env
FOUNDRY_RESOURCE_ID=alwaysonaiiirla6dym62tk
FOUNDRY_PROJECT_ID=alwaysonproj
FOUNDRY_AUTH_TYPE=api-key
FOUNDRY_API_KEY=<your-foundry-api-key>
```

Get the API key:
```bash
az cognitiveservices account keys list -n <resource-name> -g <resource-group> --query key1 -o tsv
```

### Azure subscription

All Azure commands target subscription `32eb45e9-dda3-45f8-9574-c6f85cafee1a`.

```bash
az account set --subscription 32eb45e9-dda3-45f8-9574-c6f85cafee1a
```

The `aca` CLI is pre-configured:
- Resource group: `rg-c240`
- Sandbox group: `sandbox-group-c240`
- Region: `centralus`

---

## Architecture (Local Dev)

```
Browser
  └─ http://localhost:5013 (or Cloudflare tunnel)
       ├─ / → React SPA (served as static files from Orchestra.Web/dist/)
       ├─ /api/* → ASP.NET Core API endpoints
       │    ├─ POST /api/jobs → provisions a Docker container (orchestra-worker image)
       │    ├─ GET /api/jobs/{id}/events → SSE stream of pi RPC events
       │    └─ POST /api/jobs/{id}/hitl/respond → relay human input to agent
       │
       └─ Docker containers (spawned per job)
            └─ orchestra-worker
                 ├─ pi (RPC mode) ← talks to Azure AI Foundry
                 └─ WebSocket shim (port 8765) ← API connects here
```

---

## Troubleshooting

### "No API key found for the selected model"
The `.env` file is missing or the worker image needs rebuilding. Ensure `FOUNDRY_API_KEY` is set.

### Aspire `aspire start` times out
Known issue — the CLI may not register the detached process. Use `dotnet run --project src/Orchestra.AppHost` directly instead.

### Worker container exits immediately
Check `docker logs orchestra-worker-<jobid>`. Common causes:
- Missing `npm:` prefix in packages setting (fixed in current image)
- Workspace `.pi/` folder conflicts (fixed — entrypoint removes it)

### Job stuck in "Provisioning" 
The WebSocket connection to the worker failed. Check:
- Is Docker running?
- Is the worker image built? (`docker images | grep orchestra-worker`)
- Check API logs: `tail -f /tmp/api.log`

### Cloudflare tunnel shows error page
Wait 10-15 seconds after starting — DNS propagation takes a moment. If persistent, restart:
```bash
pkill cloudflared
cloudflared tunnel --no-autoupdate --url http://127.0.0.1:5013
```
