# Orchestra CLI — Agent-Facing Command Interface

## Philosophy

Orchestra's dogfooding loop depends on agents being able to interact with the platform **from inside their sandbox**. The CLI is the primary interface — not MCP, not a REST wrapper, not an agent extension directly. A good CLI with `--help` on every command is universally usable by any agent, any shell, any automation. The worker's system prompt (`src/Orchestra.Worker/src/prompt-directives.ts`) is a thin layer that just tells the agent `orca` is available and how to use it.

**CLI first. Always.**

---

## Name

```
orca
```

Short, memorable, fits the "orchestra" theme.

---

## Design Principles

1. **Every command has `--help`** — agents read help text better than API docs
2. **JSON output by default** when stdout is not a TTY, human-friendly when it is
3. **Exit codes matter** — 0 = success, 1 = error, 2 = validation error
4. **Idempotent where possible** — re-running a command shouldn't break things
5. **No interactive prompts** — agents can't answer prompts; use flags
6. **Auth** — sandboxes: `ORCA_API_URL` + `ORCA_TOKEN` (injected). Local dev: `orca login`, or `az login` via `DefaultAzureCredential` (skipped when `ORCA_JOB_ID` is set)
7. **Offline-safe help** — `--help` works without network/auth

---

## Command Surface

```
orca — Orchestra CLI for agent workloads

COMMANDS:
  task          Manage tasks (create, list, update, complete, fail)
  job           Manage jobs (list, status, events, inspect, cancel)
  agent         Local coding agent (TUI in TTY, run for scripts)
  commit        Stage and commit local changes (human dev workflow)
  cmd           Run a slash-style command string (e.g. orca cmd "/job list")
  project       Manage projects
  repo          Manage registered git repositories
  git           Git helpers (branch, push, pr)
  pipeline      Run .orchestra/pipeline.yaml (validate, provision, dry-run)
  whoami        Show current agent identity and context
  version       Show CLI version

FLAGS:
  --api-url     Orchestra API URL (default: $ORCA_API_URL)
  --token       Auth token (default: $ORCA_TOKEN)
  --format      Output format: json, table, plain (default: auto-detect)
  --help        Show help for any command
```

---

### `orca task` — Task Management

```
orca task create          Create a new task (child of current task)
orca task list            List tasks for the current project
orca task get <id>        Get task details
orca task note            Leave agent notes without completing the task
orca task update <id>     Update task status/result
orca task complete        Mark the current task as completed
orca task fail            Mark the current task as failed
orca task children        List child tasks of the current task
orca task wait <id...>    Wait for tasks to complete (poll with backoff)
```

#### `orca task create`

The most important command — this is how agents spawn subtasks.

```
orca task create \
  --title "Implement user settings API" \
  --description "Build GET/PUT /api/settings endpoints with validation" \
  --role engineer \
  --mode auto-continue \
  --depends-on t-0042,t-0043 \
  --label component=api \
  --label priority=high

# Output:
{
  "id": "t-0044",
  "title": "Implement user settings API",
  "status": "pending",
  "parentId": "t-0041",
  "roleId": "engineer",
  "dependencies": ["t-0042", "t-0043"]
}
```

#### `orca task note`

Leave findings on a task **without** changing status. Use for validation, audit, and `wait-for-human` work. See [task-notes.md](task-notes.md).

```
orca task note \
  --summary "Validated JobView SSE: message_update OK, tool_execution_* OK, HITL dialog renders"

orca task note \
  --summary "Gap: PR button disabled when prUrl set" \
  --artifact src/Orchestra.Web/pages/JobView.tsx
```

Does **not** complete the task. Job exit + Processor moves the task to `WaitingHuman` (or `InReview` when commits were pushed).

#### `orca task complete`

```
orca task complete \
  --summary "Implemented settings API with GET/PUT endpoints, added validation, wrote 12 unit tests" \
  --artifact "src/Orchestra.Api/Controllers/SettingsController.cs" \
  --artifact "tests/SettingsTests.cs"

# Automatically:
# - Sets status to Completed
# - Records the result summary and artifacts
# - Triggers dependent task evaluation in the scheduler
```

#### `orca task fail`

```
orca task fail \
  --reason "Could not resolve the database schema conflict" \
  --severity rework

# severity: rework (retry with feedback) or redesign (kick to architect)
```

#### `orca task update`

Update task fields via `PATCH /api/tasks/{id}`. Status values are case-insensitive (`ready` = `Ready`).

```
orca task update t-0044 --status ready              # Reopen a completed/failed/in-review task
orca task update t-0044 --status ready --title "Re-run chapter review"
orca task update t-0044 --role engineer --priority 50
orca task update t-0044 --project-id 47fb11198781  # Move off Unscoped (Ready/Failed/Pending only)
```

Moving to `ready` clears `completedAt` and `assignedJobId` so the task can be run again with `orca task run`. Reassigning `projectId` is allowed only while the task is **Pending**, **Ready**, or **Failed** (API rejects Assigned/InReview/etc.).

#### `orca task list`

```
orca task list                          # All tasks in current project
orca task list --status ready           # Only ready tasks
orca task list --status completed       # Only completed tasks (case-insensitive)
orca task list --role engineer          # Tasks for engineers
orca task list --label component=api    # Filter by label
orca task list --tree                   # Show dependency tree
```

**Status filter:** hits `GET /api/tasks?status=…` (server-side). Status values are case-insensitive (`completed` = `Completed`). The Task Board does **not** use this filter — it loads all tasks and groups by column in the browser. If an agent reports "no completed tasks" but the board shows many, inspect the API filter first (see ADR-10 in [decisions.md](decisions.md)).

**Project scope:** In sandboxes, `ORCA_PROJECT_ID` is injected — `orca task list` only returns tasks for that project unless `--project-id` overrides.

---

### `orca project` — Project Management

```
orca project list         List Orchestra projects (id, name, branch, model, mode, linked repos)
orca project show         Show the active project for this directory
orca project set <ref>    Bind this repo to a project by name or id (.orchestra/project.json)
orca project unset        Remove the local project binding
```

Calls `GET /api/projects`. Each row includes `repoIds` — registry repo IDs linked via `ProjectRepos`.

**Local project context:** `orca project set my-project-name` writes `.orchestra/project.json` at the git repo root. Commands that accept `--project-id` (e.g. `orca task create`, `orca task list`) use it automatically when `ORCA_PROJECT_ID` is not set. Resolution order: `--project-id` flag → `ORCA_PROJECT_ID` env (sandboxes) → `.orchestra/project.json` (walk-up from cwd).

---

### `orca repo` — Repository Registry

```
orca repo list              List registered git repositories (id, name, url, provider, branch)
```

Calls `GET /api/repos`. Read-only listing for agents that need to discover clone targets without the web portal.

---

### `orca job` — Job Management

```
orca job list             List jobs (includes commit + PR URL columns)
orca job status <id>      Get full job record
orca job events <id>      Persisted event log (git, handoff, pr.*, lifecycle)
orca job inspect <id>     Git/PR diagnostics — why auto-PR did or did not run
orca job continue <id>    Start a new job on the same branch with prior-run context
orca job wait <id>        Poll until terminal status
orca job cancel <id>      Cancel a running job
```

#### `orca job continue`

Continue incomplete work from a **completed, failed, or cancelled** autonomous job. Creates a new sandbox on the source job's work branch (`orchestra/<jobId>` or the pushed branch) and injects prior-run context (summary, PR, last assistant message, original task) into the prompt.

```bash
orca job continue e3c241922e85 \
  --prompt "Finish splitting App.css — delete the empty App.css and verify npm run build -w web"

# Output: new job id; watch with orca job wait <new-id>
```

Does **not** work on running jobs (use Job View follow-up or `orca agent tui --attach` for remote sessions). See [openspecs/job-continuation.md](openspecs/job-continuation.md).

`orca job inspect` calls `GET /api/jobs/{id}/diagnostics` and reports blockers such as
`handoff_has_mergeable_changes_false`, `no_git_commit_sha`, or `pr_create_failed`.

---

### `orca commit` — Local Git Commit (human dev)

For **local development** only — not used inside cloud sandboxes (the worker auto-commits).

```
orca commit --message "Fix login bug"     # Stage all + commit with [orchestra] prefix
```

The TUI `/commit` slash command runs a one-shot agent session to draft a subject/body from the staged `git diff`. Use `/commit q` (or `/commitq`) for the instant heuristic (transcript + diff stat). For manual commits from the shell, use `orca commit --message`.

`--force` / `/commitf` passes `--no-verify` to `git commit`.

See [command-pattern.md](command-pattern.md) for TUI slash dispatch. Cloud agents must **not** run `git commit` — see [limits-and-concurrency.md](limits-and-concurrency.md).

---

### `orca cmd` — Slash-style command dispatch

```
orca cmd "/job list"
orca cmd "/job status abc123def456"
```

Uses the shared `CommandRegistry` in `src/Orchestra.Cli/src/lib/orca-commands.ts`. The bunli subcommands `orca job list` and `orca job status` call the same handlers.

---

### `orca git` — Git Helpers

Agents work on branches. These commands standardize the git workflow.

```
orca git branch           Show current branch name (orchestra/<jobId>)
orca git push             Stage, commit, and push current changes
orca git pr               Create a pull request from current branch to default branch
orca git diff             Show current diff summary
```

#### `orca git push`

```
orca git push --message "Add settings API endpoints"

# Equivalent to:
# git add -A
# git commit -m "[orchestra:t-0044] Add settings API endpoints"
# git push origin orchestra/<jobId>
```

#### `orca git pr`

```
orca git pr \
  --title "Add user settings page" \
  --description "Implements settings API and UI components"

# Creates PR via ADO or GitHub API
# Returns PR URL and ID
```

---

### `orca whoami` — Agent Identity

```
orca whoami

# Output:
{
  "jobId": "7d92b8d7e7c8",
  "taskId": "t-0044",
  "projectId": "proj-001",
  "role": "engineer",
  "branch": "orchestra/7d92b8d7e7c8",
  "repoUrl": "https://dev.azure.com/myorg/myproject/_git/myrepo",
  "apiUrl": "https://api.example.azurecontainerapps.io"
}
```

---

## Environment Variables (Injected by Orchestrator)

| Variable | Description |
|----------|-------------|
| `ORCA_API_URL` | Orchestra API base URL |
| `ORCA_TOKEN` | Auth token for API calls (worker sandboxes; highest priority) |
| `ORCA_JOB_ID` | Current job ID (disables Azure credential fallback when set) |
| `ORCA_DISABLE_AZURE_AUTH` | Set to `1` to skip `DefaultAzureCredential` locally |
| `ORCA_TASK_ID` | Current task ID (if task-driven) |
| `ORCA_PROJECT_ID` | Current project ID |
| `ORCA_ROLE` | Agent's role (engineer, architect, etc.) |
| `ORCA_CLI_SELF` | How agents should invoke the CLI in shell commands (e.g. `./orca` from repo launchers; defaults to `orca` on PATH) |

---

## Implementation

### Technology

**Bun + TypeScript, built with [bunli](https://bunli.dev).** The CLI uses bunli's
`createCLI` / `defineCommand` / `defineGroup` / `option` (zod schemas) and runs
directly under Bun (`bun run src/index.ts`) — no build step needed for the worker.
bunli generates `--help` and parses/validates flags from the zod option schemas.

```
src/Orchestra.Cli/
  package.json        ← type:module, bin.orca → src/index.ts, Bun scripts
  bunli.config.ts     ← bunli build/dev config (name, version, build target)
  tsconfig.json       ← noEmit (Bun runs .ts sources directly)
  bun.lock
  src/
    index.ts          ← entry (#!/usr/bin/env bun): createCLI + cli.command(...)
    types.ts          ← shared types (Config, RequestOpts, AuthConfig)
    commands/
      task.ts         ← defineGroup("task") + subcommands
      job.ts          ← defineGroup("job") + subcommands
      git.ts          ← defineGroup("git") + helpers
      whoami.ts       ← defineCommand (identity)
      login.ts        ← Entra device-code login
      logout.ts       ← clear cached credentials
    lib/
      api.ts          ← HTTP client for Orchestra API
      auth.ts         ← Entra ID / MSAL token resolution
      output.ts       ← JSON/table/plain formatting (print/error/success)
      config.ts       ← env var + flag resolution
      options.ts      ← shared --api-url/--token options + resolveConfig helper
```

**Dependencies:** runtime needs only `@bunli/core` + `zod` (plus the Azure auth
SDKs); `bunli` itself is a dev dependency (build/dev tooling).

**Build & run** (full guide: [../src/Orchestra.Cli/README.md](../src/Orchestra.Cli/README.md)):

```bash
bun run src/index.ts task list   # dev: run from source (what the worker does)
bun run build                    # one-liner → bunli build → standalone dist/index.exe
```

> Conventions worth knowing:
> - Multi-word flags use **hyphenated option keys** (`"task-id"`, `"depends-on"`) —
>   bunli maps the key verbatim to the flag name, so camelCase keys would yield
>   `--taskId`, not `--task-id`.
> - Output uses our own `print()` (console-based, TTY-aware), **not** bunli's
>   `output()` — the latter loads bunli's OpenTUI/React render runtime, which is
>   unnecessary weight for a headless agent CLI and fails to resolve under a bare
>   `bun run`. Avoiding `output()`/`render` keeps the runtime to `@bunli/core` alone.

### Installation in Worker Image

The worker image is Bun-based and has no Node. `orca` is exposed as a small
wrapper that runs the Bun entry point under Bun:

```dockerfile
# In Orchestra.Worker/Dockerfile
COPY Orchestra.Cli/ /opt/orchestra/cli/
RUN cd /opt/orchestra/cli && bun install --production \
    && printf '#!/bin/bash\nexec bun /opt/orchestra/cli/src/index.ts "$@"\n' > /usr/local/bin/orca \
    && chmod +x /usr/local/bin/orca
```

`bun install --production` pulls `@bunli/core` + `zod` (the `bunli` build tool is
a devDependency and is skipped — the CLI runs from source).

### System-prompt directive (thin wrapper)

The worker's system prompt documents that `orca` is available and provides usage examples
(this used to be a "pi skill" markdown file; the content shape is unchanged, it's just
built into `prompt-directives.ts` now):

```markdown
# Orchestra CLI Skill

The `orca` command is available in this environment for interacting with
the Orchestra task system.

## Common patterns

### Create a subtask
\`\`\`bash
orca task create --title "Fix the login bug" --role engineer --mode auto-continue
\`\`\`

### Mark current task done
\`\`\`bash
orca task note --summary "Validated SSE rendering — all event types OK"
# wait-for-human: note only; human approves on task board

orca task complete --summary "Fixed the login bug by updating the auth middleware"
# auto-continue: closes task and unlocks dependents
\`\`\`

### Push changes and create PR
\`\`\`bash
orca git push --message "Fix login bug"
orca git pr --title "Fix login authentication"
\`\`\`

Run `orca --help` or `orca <command> --help` for full usage.
```

This is NOT a tool registration — it doesn't register `orca` as a tool. It just tells the
agent that `orca` exists and how to use it; the agent calls it via the `bash` tool.

---

## API Endpoints Required

The CLI calls the Orchestra API. These endpoints are needed:

```
# Task endpoints (new)
POST   /api/tasks                    → create task
GET    /api/tasks                    → list tasks (with filters)
GET    /api/tasks/{id}               → get task
PATCH  /api/tasks/{id}               → update task
POST   /api/tasks/{id}/note             → leave agent notes (no status change)
POST   /api/tasks/{id}/complete      → mark completed with result
POST   /api/tasks/{id}/fail          → mark failed with reason

# Git/PR endpoints (new)
POST   /api/jobs/{id}/pr             → create PR for job's branch

# Existing endpoints (already built)
GET    /api/jobs                     → list jobs
GET    /api/jobs/{id}                → get job
DELETE /api/jobs/{id}                → cancel job
```

---

## `orca agent` — Local Coding Agent

Foundry-backed agent on the developer machine. Uses `@orchestra/agent-client` (`LocalSession`) over `@orchestra/harness` — same loop as the cloud Worker, with `interactive` vs `autonomous` mode.

```
orca agent              # TTY → interactive TUI; non-TTY → agent run help
orca agent tui          # Explicit TUI alias
orca agent run          # Headless one-shot or multi-turn
orca agent login        # Configure ~/.orca/azure-foundry.config.json
```

### `orca agent tui`

Interactive multi-turn session. Default mode is `interactive` (wait for user follow-ups). `--autonomous` matches cloud Worker auto-continue behavior.

| Flag | Description |
|------|-------------|
| `--prompt` | Optional initial message |
| `--model` | Foundry deployment id |
| `--cwd` | Working directory |
| `--autonomous` | Auto-continue when deliverables incomplete |
| `--scratch-dir` | Scratch directory (default `.orchestra`) |
| `--remote [branch]` | Run the session on a cloud sandbox. The CLI only names the branch (argument, current branch, or generated `remote/<timestamp>` when on the trunk) — the sandbox clones it if it exists on origin, or creates it from the trunk and pushes it. Local git state is never mutated; warnings describe what the session won't include ([openspecs/remote-sessions.md](openspecs/remote-sessions.md)) |

Requires a TTY. See [agent-tui.md](agent-tui.md).

### `orca agent run`

Headless agent for scripts and CI. Requires `--prompt` or `--prompt-file`.

| Flag | Description |
|------|-------------|
| `--prompt` / `--prompt-file` | Initial prompt (required) |
| `--model` | Foundry deployment id |
| `--cwd` | Working directory |
| `--autonomous` | Cloud-like auto-continue |
| `--json-events` | Emit harness events as JSON lines |
| `--max-turns` | Max follow-up turns (`0` = one-shot) |

Exit codes: `0` clean, `2` needs-human / validation, `3` rate-limit, `1` error.

### `orca agent login`

Interactive Foundry credential setup. Writes `~/.orca/azure-foundry.config.json` (same shape as `@orchestra/agent` config).

---

### `orca pipeline` — Pipeline contract runner

Runs workflows from `.orchestra/pipeline.yaml`. Same contract for local dev, worker sandboxes, and CI. See [pipeline-contract.md](pipeline-contract.md).

```
orca pipeline validate              Run validate workflow (default context: auto)
orca pipeline run [workflow]        Run a named workflow
orca pipeline provision             Install missing capabilities (dotnet, node, python)
orca pipeline dry-run [workflow]    Show planned steps without executing
orca pipeline discover              Show inferred toolchain markers
```

| Flag | Description |
|------|-------------|
| `--context sandbox\|ci\|auto` | Execution context (default: `auto`) |
| `--repo-dir PATH` | Repo root (default: cwd) |
| `--tools-dir PATH` | Provision install dir (default: `ORCHESTRA_SCRATCH_DIR/tools`) — **`provision` only** |
| `--dry-run` | Resolve only; do not execute steps (`run` / `validate`) |

**Provision vs validate:** `validate` and `run` never install toolchains — they only execute contract steps. In sandbox context they read tools already installed under the scratch tools directory via `PATH`. Cloud workers call `provision` at bootstrap (`bootstrapToolchain`); locally run `orca pipeline provision --context sandbox` once if dotnet/node/python are missing from PATH.

```bash
./scripts/validate.sh                              # thin wrapper → orca pipeline run validate
orca pipeline validate                             # local (tools on PATH)
orca pipeline provision --context sandbox          # install dotnet/node/python if missing
orca pipeline validate --context sandbox           # after provision or in worker sandbox
```

---

## Dogfooding Flow

```
1. Human creates root task: "Add user settings feature"

2. PO agent runs, calls:
   orca task create --title "Design settings API" --role architect
   orca task create --title "Build settings API" --role engineer --depends-on <design-id>
   orca task create --title "Build settings UI" --role engineer --depends-on <design-id>
   orca task create --title "Review & integrate" --role integrator --depends-on <api-id>,<ui-id>
   orca task complete --summary "Decomposed into 4 subtasks"

3. Scheduler sees design task is ready → provisions sandbox → architect agent runs

4. Architect agent calls:
   orca task complete --summary "Designed API: GET/PUT /settings" --artifact "docs/settings-api.md"

5. Scheduler sees API and UI tasks are ready → provisions 2 sandboxes in parallel

6. Engineer agents each call:
   orca git push --message "Implement settings API"
   orca git pr --title "Settings API implementation"
   orca task complete --summary "Built and tested settings API"

7. Scheduler sees integrator task is ready → provisions sandbox

8. Integrator agent merges branches, runs tests, calls:
   orca task complete --summary "Merged and tested, all green"
```

---

## Open Questions

| # | Question |
|---|---------|
| CQ-01 | Should `orca` be a standalone npm package published to the registry, or bundled in the worker image only? |
| CQ-02 | Token auth for the CLI — should we use the sandbox's managed identity, a job-scoped JWT, or a simple shared secret? |
| CQ-03 | Should `orca git pr` call the ADO/GitHub API directly, or go through the Orchestra API (which proxies the call)? Going through Orchestra is cleaner for auth but adds latency. |
| CQ-04 | Should `orca task wait` block the agent (polling) or should the scheduler handle dependency resolution entirely? |
| CQ-05 | Rate limiting — should the CLI enforce a max tasks-per-minute to prevent runaway decomposition? |
