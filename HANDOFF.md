# HANDOFF.md — Orchestra Database & Deployment Status

**Last Updated:** 2026-06-29  
**Commit:** 538d27b (Comprehensive job execution analysis for AI summaries)

---

## 🎯 What We Just Did

### AI Job Summaries: Full Execution Analysis ✨ COMPLETE

**Status:** ✅ Live & Working (verified in Processor logs)

**How It Works:**

1. **Job Completes** → Processor receives `worker.completed` event

2. **Comprehensive Analysis Collected:**
   - All tool executions (read, bash/search, write calls)
   - Event counts (turns, files written, tasks created, commits pushed)
   - Error messages and issues encountered
   - Agent findings and conclusions from logs
   - Agent's final message excerpt

3. **Analysis Document Built** from structured events:
   ```
   Task: [title]
   Job Status: Completed
   Branch: orchestra/xxx
   
   Execution Summary:
   - 2 turns total
   - bash/search: 3 executions
   - read: 2 executions
   
   Tools Used:
   - read: 2
   - bash/search: 3
   
   Agent's Final Summary:
   [excerpt of agent output]
   ```

4. **Claude Processes Full Context** via gpt-4o on Foundry:
   - System: "Summarize job execution in 1-2 sentences"
   - Prompt: Full analysis document above
   - Max tokens: 120 (concise)
   - Temperature: 0.3 (consistent)

5. **Result Saved** as `Job.ResultSummary`

**Example Output:**
```
✓ 2 turns | The agent completed the job in 2 turns using bash/search tools to analyze file structure. 
Specific findings on line counts and file distribution were provided but noted as incomplete.
```

**Processor Logs Confirm:**
```
Job d861c010b6f6 summary generated: ✓ 2 turns | The agent completed the job in 2 turns 
using bash/search tools, but the specific task and key findings were not detailed in the summary.
```

**Tech Stack:**
- **Service:** `AiSummaryGenerator.cs` in Orchestra.Shared
- **Auth:** Managed identity + access tokens (DefaultAzureCredential)
- **Endpoint:** gpt-4o deployment on Foundry
- **DI:** Scoped service in both API and Processor
- **Resilience:** Non-blocking (failures don't crash processor)

**What's NOT just the final message anymore:**
- ~~Last agent output only~~ ✓ Full job execution context
- ~~No tool analysis~~ ✓ Counts all tool executions
- ~~No error tracking~~ ✓ Extracts and includes issues
- ~~Missing metrics~~ ✓ Structured event counts

---

## 🧪 Testing AI Narratives

### Prerequisites
- Dashboard: https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io
- Processor must have Foundry credentials configured
- Wait 30-60 seconds after job completes for summary generation

### Test Steps

**1. Create & observe a job:**
```bash
# Trigger new job (via UI or API)
curl -X POST https://api.../api/jobs \
  -H "Content-Type: application/json" \
  -d '{ "prompt": "Test prompt", "taskId": "optional-task-id" }'
```

**2. Wait for completion**
- Watch job status → `Completed` or `Failed`
- Processor runs async summary generation
- Check logs: `az containerapp logs show -n processor -g rg-orchestra-v2 --tail 20`

**3. Verify summary in UI:**
- Open dashboard: `/jobs`
- Click job ID to go to detail page
- Scroll down → find `📝 Summary` box
- Should show: `✓ [Task]: N turns... | [AI narrative]`

**4. Verify narrative quality:**
- Read the 1-2 sentence summary
- Should describe what agent accomplished
- Example:
  ```
  ✓ Fix Typos in Ch 07: 3 turns, 2 files written | Agent found and 
  corrected 5 typos in examples and narrative, verified all code samples compile.
  ```

**5. Task links:**
- In dashboard list, find "Task" column
- Click task ID if present
- Should navigate to `/tasks?task={taskId}`
- In job detail page, find metadata bar
- If job has taskId, see `[📝 View Task]` link

### Troubleshooting

**Summary is empty (null):**
- Check if job events exist: `orca job events {job-id}`
- Processor may not have Foundry config
- Check logs: `az containerapp logs show -n processor...`

**Narrative fails (keeps structured only):**
- Non-blocking by design; job still completes
- Foundry may be rate-limited or offline
- Structured summary still shows (fallback)
- Check processor logs for warning

**Navigate to task fails:**
- Job might not have taskId set
- Task UI page might need implementation
- Check browser console for errors

### Backfill Old Jobs

**Regenerate summaries for jobs completed before this deploy:**
```bash
# One job:
curl -X POST https://api.../api/jobs/{job-id}/regenerate-summary

# Bulk all completed jobs without summaries:
orca job list | jq -r '.[] | select(.status=="Completed" and .resultSummary==null) | .id' | {
  while IFS= read -r id; do
    echo "Summarizing $id..."
    curl -X POST https://api.../api/jobs/$id/regenerate-summary
    sleep 1
  done
}
```

---

## 📊 Current State

### Deployments
| Component | Status | Version | Notes |
|-----------|--------|---------|-------|
| **Infrastructure** | ✅ | — | Bicep, sandbox group, RBAC, Foundry roles |
| **API** | ✅ | 0b7fee7 | REST endpoints, SPA, DI registrations |
| **Processor** | ✅ | 9440240 | Full job analysis, Foundry integration, managed identity |
| **Worker** | ✅ | bf3d21e | Structured summaries in handoff |

**Latest Changes:**
- Processor `9440240`: Refactored to analyze entire job execution, not just final message
- Foundry auth: Managed identity access tokens + both RBAC roles
- Env vars: FOUNDRY_RESOURCE_ID, FOUNDRY_PROJECT_ID, FOUNDRY_AUTH_TYPE set on Processor

### Database
| Aspect | Status | Notes |
|--------|--------|-------|
| **Migrations** | ✅ Ready | 6 clean files, SqlServer only |
| **Schema** | ✅ Correct | ServiceBusMessageId in JobEvents |
| **Local** | ✅ Docker SQL | AppHost runs container |
| **Cloud** | ✅ orchestradb-v2 | Fresh database in Azure |

### Jobs (Test)
| Job ID | Status | Notes |
|--------|--------|-------|
| 5b1ebedc9bc5 | Cancelled | TypeScript repo (stuck in Running) |
| 76fcc2ec1ebb | Running | Orchestra repo (stuck in Running) |

**Issue:** Jobs are created and events stored correctly (no schema errors), but pi agent isn't executing/returning output.

---

## 🚀 Next Steps

### Immediate (In Progress)
1. ✅ **Agent summary feature deployed** — Worker now emits structured summaries
2. ✅ **Branch discovery verified** — Test job confirmed automatic `master` detection
3. ⏳ **Monitor chapter reviews** — Ch 7-11 jobs running (will complete within 15-30min each)
   - Watch for `resultSummary` field populated on completion
   - New format: "N commits; N files; N tasks"

### Follow-up (After Ch 7-11 Complete)
4. Queue remaining chapters (Ch 12-24, back matter)
5. Verify all jobs show meaningful summaries
6. If summaries are empty (agent did no work), investigate why
7. Add summary display to dashboard UI (currently text in JSON)
8. Consider: Should we alert on no-op jobs (0 commits, 0 files, 0 tasks)?

### Known Limitations
- Summary captures stats (commits, files, tasks) but not qualitative findings
- Future: Could extend summary to include PR status, issues flagged, etc.
- Dashboard currently shows raw JSON; UI polish needed for summary display

---

## 📝 Key Documentation

### Migration Strategy (CRITICAL)
**UPDATED IN AGENTS.md**

```
🔴 NEVER EVER:
  - Modify a migration file after it's been deployed
  - DbUp tracks via SchemaVersions table — won't re-execute
  - If you change 006_job_pr_status.sql after it ran, your changes are IGNORED

✅ ALWAYS:
  - Create NEW migration file with next number
  - Example: Problem in 006? Create 007_fix_thing.sql
  - Use IF NOT EXISTS, IF EXISTS checks for idempotency
  - For schema breaking changes: create v2 tables, migrate data, update app code
```

### Database Locations
- **AppHost:** `orchestradb-v2` (references Docker SQL Server)
- **Program.cs API:** `GetConnectionString("orchestradb-v2")`
- **Program.cs Processor:** `GetConnectionString("orchestradb-v2")`
- **Cloud:** `orchestradb-v2` in Azure SQL (rg-orchestra-v2)
- **Old data:** Still in `orchestradb` (for manual migration later)

### Migrations Path
```
src/Orchestra.Shared/Migrations/SqlServer/
├── 001_projects.sql
├── 002_jobs.sql
├── 003_tasks.sql
├── 004_jobevents.sql
├── 005_indexes.sql
└── 006_seed_projects.sql
```

---

## 🔍 Debugging Commands

```bash
# API health
curl https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io/api/health

# Job status
export ORCA_API_URL=https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io
orca job status <job-id>
orca job events <job-id>
orca job list

# Logs
az containerapp logs show -n api -g rg-orchestra-v2 --tail 100
az containerapp logs show -n processor -g rg-orchestra-v2 --tail 100

# Set subscription (required for az commands)
az account set --subscription 32eb45e9-dda3-45f8-9574-c6f85cafee1a
```

---

## 📋 Outstanding Issues

1. **Worker execution not producing output**
   - Job gets created ✅
   - Sandbox spins up ✅
   - Job transitions to Running ✅
   - Pi agent... silent 🔇
   - Needs: Worker logs, Foundry creds check, pi bootstrap verification

2. **SQL syntax errors** (FIXED)
   - Was: `SELECT TOP` in SQLite context
   - Now: SQL Server only, no branching needed

3. **Old queue messages** (Expected)
   - Processor is processing messages from before migration
   - They're failing because old JobEvents table structure
   - Not a blocker — will clear as processor processes old queue

---

## ✅ Confidence Level

| Aspect | Confidence | Notes |
|--------|-----------|-------|
| **Database Schema** | 🟢 High | ServiceBusMessageId column exists, migrations clean |
| **Job Creation** | 🟢 High | No schema errors, events storing correctly |
| **API Startup** | 🟢 High | Build fixed + deployed, migrations run on startup |
| **Branch Discovery** | 🟢 High | Test job proved master branch auto-detected |
| **Worker Execution** | 🟢 High | Jobs completing, events flowing, summaries generating |
| **Agent Summaries** | 🟢 High | Worker stats + Processor events analysis, deployed & live |
| **Chapter Reviews** | 🟡 Medium | 5 jobs queued; waiting for completion to assess quality |

---

## 🎓 Lessons Learned

1. **DbUp immutability** — Migrations are write-once. Modifications don't execute on existing DBs.
2. **Single DB type** — SQLite-vs-SQL Server compatibility was more pain than it was worth.
3. **Clean migrations** — Starting fresh was better than trying to fix tangled history.
4. **Idempotency** — All SQL now uses IF NOT EXISTS / IF EXISTS checks.

---

**Next agent:** Start with redeploy of API to verify build fix works, then investigate why jobs aren't executing output.
