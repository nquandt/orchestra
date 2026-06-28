"use strict";

const { Command } = require("commander");
const { getConfig, validateConfig } = require("../lib/config");
const { request } = require("../lib/api");
const { print, error, success } = require("../lib/output");

function registerTaskCommands(program) {
  const task = program
    .command("task")
    .description("Manage tasks (create, list, get, complete, fail, children, wait)");

  // ── task create ───────────────────────────────────────────────────────────
  task
    .command("create")
    .description("Create a new task (child of current task if ORCA_TASK_ID is set)")
    .requiredOption("--title <title>", "Task title")
    .option("--description <desc>", "Task description (prompt for the agent)", "")
    .option("--project-id <id>", "Project ID (default: $ORCA_PROJECT_ID)")
    .option("--role <role>", "Role to execute this task (engineer, architect, reviewer, etc.)")
    .option("--mode <mode>", "Execution mode: auto-continue or wait-for-human", "wait-for-human")
    .option("--depends-on <ids>", "Comma-separated task IDs this depends on")
    .option("--dependency-rule <rule>", "Dependency rule: all or any", "all")
    .option("--priority <n>", "Priority (lower = higher priority)", "100")
    .option("--label <kv...>", "Labels as key=value pairs (repeatable)")
    .addHelpText(
      "after",
      `
Examples:
  orca task create --title "Build settings API" --role engineer
  orca task create --title "Review changes" --role reviewer --depends-on t-001,t-002
  orca task create --title "Fix bug" --mode auto-continue --label component=api --label severity=high`
    )
    .action(async (opts) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const labels = {};
      if (opts.label) {
        for (const kv of opts.label) {
          const eq = kv.indexOf("=");
          if (eq > 0) labels[kv.slice(0, eq)] = kv.slice(eq + 1);
        }
      }

      const body = {
        title: opts.title,
        description: opts.description,
        parentId: cfg.taskId || null,
        projectId: opts.projectId || cfg.projectId || null,
        roleId: opts.role || null,
        mode: opts.mode,
        dependencyIds: opts.dependsOn || null,
        dependencyRule: opts.dependencyRule,
        priority: parseInt(opts.priority, 10),
        labels: Object.keys(labels).length > 0 ? JSON.stringify(labels) : null,
        createdBy: cfg.jobId ? `agent:${cfg.jobId}` : "cli",
      };

      const result = await request(cfg.apiUrl, "/api/tasks", {
        method: "POST",
        body,
        token: cfg.token,
      });
      print(result, { format: program.opts().format });
      success(`Task created: ${result.id}`);
    });

  // ── task list ─────────────────────────────────────────────────────────────
  task
    .command("list")
    .description("List tasks for the current project")
    .option("--status <status>", "Filter by status (pending, ready, assigned, completed, failed)")
    .option("--role <role>", "Filter by role")
    .option("--label <kv>", "Filter by label (key=value)")
    .option("--project-id <id>", "Project ID (default: $ORCA_PROJECT_ID)")
    .option("--tree", "Show as dependency tree")
    .addHelpText(
      "after",
      `
Examples:
  orca task list
  orca task list --status ready
  orca task list --role engineer --label component=api`
    )
    .action(async (opts) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const query = {};
      if (opts.status) query.status = opts.status;
      if (opts.role) query.role = opts.role;
      if (opts.label) query.label = opts.label;
      query.projectId = opts.projectId || cfg.projectId;

      const result = await request(cfg.apiUrl, "/api/tasks", {
        token: cfg.token,
        query,
      });

      if (opts.tree) {
        printTree(result);
      } else {
        print(result, {
          format: program.opts().format,
          columns: ["id", "title", "status", "roleId", "priority"],
          headers: { id: "ID", roleId: "ROLE" },
        });
      }
    });

  // ── task get ──────────────────────────────────────────────────────────────
  task
    .command("get <id>")
    .description("Get task details")
    .addHelpText("after", "\nExamples:\n  orca task get t-0044")
    .action(async (id) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const result = await request(cfg.apiUrl, `/api/tasks/${id}`, {
        token: cfg.token,
      });
      print(result, { format: program.opts().format });
    });

  // ── task run ──────────────────────────────────────────────────────────────
  task
    .command("run <id>")
    .description("Start a sandbox job for a ready or failed task")
    .addHelpText("after", "\nExamples:\n  orca task run abc123")
    .action(async (id) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const result = await request(cfg.apiUrl, `/api/tasks/${id}/run`, {
        method: "POST",
        token: cfg.token,
      });
      print(result, { format: program.opts().format });
      success(`Job started for task ${id}: ${result.job?.id ?? "unknown"}`);
    });

  // ── task approve ──────────────────────────────────────────────────────────
  task
    .command("approve <id>")
    .description("Approve a wait-for-human task and return it to Ready")
    .addHelpText("after", "\nExamples:\n  orca task approve abc123")
    .action(async (id) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const result = await request(cfg.apiUrl, `/api/tasks/${id}/approve`, {
        method: "POST",
        token: cfg.token,
      });
      print(result, { format: program.opts().format });
      success(`Task ${id} approved → Ready`);
    });

  // ── task jobs ─────────────────────────────────────────────────────────────
  task
    .command("jobs <id>")
    .description("List jobs that ran for a task")
    .addHelpText("after", "\nExamples:\n  orca task jobs abc123")
    .action(async (id) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const result = await request(cfg.apiUrl, `/api/tasks/${id}/jobs`, {
        token: cfg.token,
      });
      print(result, {
        format: program.opts().format,
        columns: ["id", "status", "model", "createdAt"],
        headers: { id: "JOB", createdAt: "CREATED" },
      });
    });

  // ── task note ─────────────────────────────────────────────────────────────
  task
    .command("note")
    .description("Leave agent notes on a task without changing its status")
    .option("--task-id <id>", "Task ID (default: $ORCA_TASK_ID)")
    .option("--summary <text>", "Notes: findings, pass/fail, file paths")
    .option("--artifact <path...>", "Artifact paths or URLs (repeatable)")
    .option("--append", "Append to existing notes instead of replacing")
    .addHelpText(
      "after",
      `
Examples:
  orca task note --summary "Validated JobView SSE handling — all event types render correctly"
  orca task note --summary "Gap found in PR button logic" --artifact src/Orchestra.Web/JobView.tsx
  orca task note --append --summary "Follow-up: also checked TaskBoard column mapping"`
    )
    .action(async (opts) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const taskId = opts.taskId || cfg.taskId;
      if (!taskId) error("No task ID. Set ORCA_TASK_ID or pass --task-id.", 2);

      const summary = opts.summary?.trim() ?? "";
      const artifacts = opts.artifact || [];
      if (!summary && artifacts.length === 0)
        error("Provide --summary and/or --artifact.", 2);

      const body = {
        summary: summary || null,
        artifacts: artifacts.length > 0 ? artifacts : null,
        append: !!opts.append,
      };

      const result = await request(cfg.apiUrl, `/api/tasks/${taskId}/note`, {
        method: "POST",
        body,
        token: cfg.token,
      });
      print(result, { format: program.opts().format });
      success(`Notes saved on task ${taskId}`);
    });

  // ── task complete ─────────────────────────────────────────────────────────
  task
    .command("complete")
    .description("Mark the current task as completed")
    .option("--task-id <id>", "Task ID (default: $ORCA_TASK_ID)")
    .option("--summary <text>", "Summary of what was accomplished", "")
    .option("--artifact <path...>", "Artifact paths or URLs (repeatable)")
    .addHelpText(
      "after",
      `
Examples:
  orca task complete --summary "Built and tested the settings API"
  orca task complete --summary "Done" --artifact src/api.js --artifact tests/api.test.js`
    )
    .action(async (opts) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const taskId = opts.taskId || cfg.taskId;
      if (!taskId) error("No task ID. Set ORCA_TASK_ID or pass --task-id.", 2);

      const body = {
        summary: opts.summary,
        artifacts: opts.artifact || [],
        sessionId: cfg.jobId || null,
      };

      const result = await request(cfg.apiUrl, `/api/tasks/${taskId}/complete`, {
        method: "POST",
        body,
        token: cfg.token,
      });
      print(result, { format: program.opts().format });
      success(`Task ${taskId} completed`);
    });

  // ── task fail ─────────────────────────────────────────────────────────────
  task
    .command("fail")
    .description("Mark the current task as failed")
    .option("--task-id <id>", "Task ID (default: $ORCA_TASK_ID)")
    .requiredOption("--reason <text>", "Reason for failure")
    .option("--severity <level>", "Severity: rework or redesign", "rework")
    .addHelpText(
      "after",
      `
Examples:
  orca task fail --reason "Database migration conflict"
  orca task fail --reason "Architecture needs rethinking" --severity redesign`
    )
    .action(async (opts) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const taskId = opts.taskId || cfg.taskId;
      if (!taskId) error("No task ID. Set ORCA_TASK_ID or pass --task-id.", 2);

      const body = {
        reason: opts.reason,
        severity: opts.severity,
      };

      const result = await request(cfg.apiUrl, `/api/tasks/${taskId}/fail`, {
        method: "POST",
        body,
        token: cfg.token,
      });
      print(result, { format: program.opts().format });
      success(`Task ${taskId} marked as failed`);
    });

  // ── task children ─────────────────────────────────────────────────────────
  task
    .command("children")
    .description("List child tasks of the current task")
    .option("--task-id <id>", "Task ID (default: $ORCA_TASK_ID)")
    .addHelpText("after", "\nExamples:\n  orca task children\n  orca task children --task-id t-0041")
    .action(async (opts) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const taskId = opts.taskId || cfg.taskId;
      if (!taskId) error("No task ID. Set ORCA_TASK_ID or pass --task-id.", 2);

      const result = await request(cfg.apiUrl, "/api/tasks", {
        token: cfg.token,
        query: { parentId: taskId },
      });
      print(result, {
        format: program.opts().format,
        columns: ["id", "title", "status", "roleId"],
        headers: { id: "ID", roleId: "ROLE" },
      });
    });

  // ── task wait ─────────────────────────────────────────────────────────────
  task
    .command("wait <ids...>")
    .description("Wait for tasks to complete (polls with backoff)")
    .option("--timeout <seconds>", "Max seconds to wait", "300")
    .option("--interval <seconds>", "Poll interval", "5")
    .addHelpText("after", "\nExamples:\n  orca task wait t-001 t-002\n  orca task wait t-001 --timeout 60")
    .action(async (ids, opts) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const timeout = parseInt(opts.timeout, 10) * 1000;
      const interval = parseInt(opts.interval, 10) * 1000;
      const start = Date.now();
      const terminal = new Set(["completed", "failed", "cancelled"]);

      while (Date.now() - start < timeout) {
        const results = await Promise.all(
          ids.map((id) =>
            request(cfg.apiUrl, `/api/tasks/${id}`, { token: cfg.token })
          )
        );

        const allDone = results.every((t) => terminal.has(t.status?.toLowerCase()));
        if (allDone) {
          print(results, {
            format: program.opts().format,
            columns: ["id", "title", "status"],
          });
          const anyFailed = results.some((t) => t.status?.toLowerCase() !== "completed");
          process.exit(anyFailed ? 1 : 0);
        }

        if (process.stdout.isTTY) {
          const elapsed = Math.round((Date.now() - start) / 1000);
          const statuses = results.map((t) => `${t.id}:${t.status}`).join(", ");
          process.stderr.write(`\r[${elapsed}s] Waiting... ${statuses}  `);
        }

        await new Promise((r) => setTimeout(r, interval));
      }

      error("Timeout waiting for tasks to complete", 1);
    });
}

/**
 * Print tasks as an indented dependency tree.
 */
function printTree(tasks) {
  const byParent = {};
  for (const t of tasks) {
    const pid = t.parentId || "__root__";
    if (!byParent[pid]) byParent[pid] = [];
    byParent[pid].push(t);
  }

  function walk(parentId, indent) {
    const children = byParent[parentId] || [];
    for (const t of children) {
      const statusIcon =
        t.status === "completed" ? "✓" :
        t.status === "failed" ? "✗" :
        t.status === "running" || t.status === "assigned" ? "▶" :
        t.status === "ready" ? "○" : "·";
      console.log(`${indent}${statusIcon} ${t.id} ${t.title} [${t.status}]`);
      walk(t.id, indent + "  ");
    }
  }

  // Find roots — tasks whose parentId is null or not in the set
  const ids = new Set(tasks.map((t) => t.id));
  const roots = tasks.filter((t) => !t.parentId || !ids.has(t.parentId));
  for (const r of roots) {
    const statusIcon = r.status === "completed" ? "✓" : r.status === "failed" ? "✗" : "○";
    console.log(`${statusIcon} ${r.id} ${r.title} [${r.status}]`);
    walk(r.id, "  ");
  }
}

module.exports = { registerTaskCommands };
