# Events Feed — Implementation Output

## Status: ✅ Complete

## Files Changed

| File | Change |
|------|--------|
| `src/Orchestra.Shared/Data/JobEventRepository.cs` | Added `GetRecentAsync(jobId?, eventType?, since?, limit)` |
| `src/Orchestra.Api/Program.cs` | Added `GET /api/events`, `GET /api/events/stream`, `POST /api/jobs/{id}/steer`, `SteerRequest` DTO, synthetic job.created + sandbox.created + job.running events |
| `src/Orchestra.Web/src/services/api.ts` | Added `JobEventDto`, `fetchEvents()`, `subscribeToAllEvents()`, `steerJob()` |
| `src/Orchestra.Web/src/pages/EventsFeed.tsx` | New — full events feed component |
| `src/Orchestra.Web/src/App.tsx` | Added Events tab (Jobs | Tasks | Events) |

## What Was Built

### API
- `GET /api/events` — paginated global event log with filters (jobId, eventType, since, limit)
- `GET /api/events/stream` — SSE stream polling SQL every 500ms for new events across all jobs
- `POST /api/jobs/{id}/steer` — sends steer command to running agent via RpcBridgeService
- **Synthetic events** now emitted at: job created, sandbox provisioned, job running

### Frontend
- **Events tab** in main nav (Jobs | Tasks | **Events**)
- Category filter bar: All | 🔵 job | 🟣 sandbox | 🤖 agent | 💬 message | ⚙️ tool | 📋 task | ❌ error
- Job ID dropdown filter + text search
- Live/Paused toggle (SSE subscription)
- Each row: relative timestamp (with absolute on hover), icon, event type, job ID (clickable → JobView), summary
- Expand any row to see full raw JSON `data`
- Load more button when 100+ events loaded

## Validation
- `dotnet build` → 0 errors, 0 warnings ✅
- `npm run build` → 221KB bundle, clean ✅

## Notes
- `GetRecentAsync` uses `TOP (@Limit)` + `ORDER BY CreatedAt DESC` — returns newest first
- The SSE stream tracks `lastSeen` by max `CreatedAt` to avoid duplicate events
- Synthetic events use `Guid.NewGuid().ToString("N")[..12]` for IDs (consistent with existing pattern)
- `steerJob()` in api.ts is ready for the SDK worker redesign; currently routes through RpcBridgeService
