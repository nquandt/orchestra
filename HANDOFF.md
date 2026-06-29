# HANDOFF.md — Orchestra Database & Deployment Status

**Last Updated:** 2026-06-29  
**Commit:** 7b378ef (UI: show job summaries, task links in job list and job view)

---

## 🎯 What We Just Did

### 1. **UI: Job Summaries Visible** ✅

**Where summaries show up:**
- **JobView** (detail page): Summary displayed in a box right after job metadata
  - Label: "📝 Summary"
  - Shows structured text (turns, files, tasks, commits)
  - Example: `✓ Ch 18 Observability: 4 turns`
- **Dashboard** (job list): Summary not shown in list (too much data per row)

**How they get there:**
- Processor generates automatically when job completes
- Pulls task title from database (not text parsing)
- Counts structured events (turns, files, tasks, commits)
- Persists to `Job.ResultSummary` 

### 2. **Task Linking** ✅

**Dashboard Job List:**
- New "Task" column added between Prompt and Model
- Shows clickable task ID (first 8 chars) if job.taskId exists
- Dash (—) if no task (manually created job)
- Link navigates to `/tasks?task={taskId}`

**JobView Detail:**
- Task link in top metadata bar (right-aligned)
- Format: `[📝 View Task]`
- Only shows if job.taskId is set
- Navigates to `/tasks?task={taskId}`

### 3. **Backfill API** ✅

**New endpoint:** `POST /api/jobs/{id}/regenerate-summary`
- For jobs that completed before summaries existed
- Analyzes all events, generates summary, persists it
- Returns: `{ resultSummary: "✓ ..." }`

**To backfill old jobs:**
```bash
# One job:
curl -X POST https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io/api/jobs/{job-id}/regenerate-summary

# Bulk (via orca job list + loop):
orca job list | jq -r '.[] | select(.status=="Completed" and .resultSummary==null) | .id' | while read id; do
  curl -X POST https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io/api/jobs/$id/regenerate-summary
done
```

**Deployed:** API `7b378ef`

---

## 📊 Current State

### Deployments
| Component | Status | Notes |
|-----------|--------|-------|
| **Infrastructure** | ✅ Deployed | Bicep, sandbox group, RBAC all working |
| **API** | ✅ Deployed | Branch discovery + ListOrderedAsync fix (bf3d21e) |
| **Processor** | ✅ Deployed | JobSummarizer service (uses Task DB title + event analysis, no text parsing) (ab72ab5) |
| **Worker** | ✅ Deployed | Structured agent summaries in buildHandoffObject() (bf3d21e) |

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
