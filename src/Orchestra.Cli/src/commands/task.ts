import { defineCommand, defineGroup, option } from "@bunli/core";
import { z } from "zod";
import { request } from "../lib/api.ts";
import { print, error, success } from "../lib/output.ts";
import { baseOptions, requirePositional, resolveConfig } from "../lib/options.ts";

const create = defineCommand({
  name: "create",
  description: "Create a new task (child of current task if ORCA_TASK_ID is set)",
  options: {
    title: option(z.string(), { description: "Task title" }),
    description: option(z.string().default(""), { description: "Task description (prompt for the agent)" }),
    "project-id": option(z.string().optional(), {
      description: "Project ID (default: $ORCA_PROJECT_ID, else .orchestra/project.json)",
    }),
    role: option(z.string().optional(), { description: "Role to execute this task (engineer, architect, reviewer, etc.)" }),
    mode: option(z.string().default("wait-for-human"), { description: "Execution mode: auto-continue or wait-for-human" }),
    "depends-on": option(z.string().optional(), { description: "Comma-separated task IDs this depends on" }),
    "dependency-rule": option(z.string().default("all"), { description: "Dependency rule: all or any" }),
    priority: option(z.coerce.number().default(100), { description: "Priority (lower = higher priority)" }),
    label: option(z.array(z.string()).optional(), { description: "Labels as key=value pairs (repeatable)", repeatable: true }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);

    const labels: Record<string, string> = {};
    for (const kv of flags.label ?? []) {
      const eq = kv.indexOf("=");
      if (eq > 0) labels[kv.slice(0, eq)] = kv.slice(eq + 1);
    }

    const body = {
      title: flags.title,
      description: flags.description,
      parentId: cfg.taskId || null,
      projectId: flags["project-id"] || cfg.projectId || null,
      roleId: flags.role || null,
      mode: flags.mode,
      // API expects string[]; --depends-on stays comma-separated on the command line
      dependencyIds: flags["depends-on"]
        ? flags["depends-on"].split(",").map((s) => s.trim()).filter(Boolean)
        : null,
      dependencyRule: flags["dependency-rule"],
      priority: flags.priority,
      labels: Object.keys(labels).length > 0 ? JSON.stringify(labels) : null,
      createdBy: cfg.jobId ? `agent:${cfg.jobId}` : "cli",
    };

    const result = await request(cfg.apiUrl, "/api/tasks", { method: "POST", body, token: cfg.token });
    print(result);
    success(`Task created: ${result.id}`);
  },
});

const list = defineCommand({
  name: "list",
  description: "List tasks for the current project",
  options: {
    status: option(z.string().optional(), { description: "Filter by status (pending, ready, assigned, completed, failed)" }),
    role: option(z.string().optional(), { description: "Filter by role" }),
    label: option(z.string().optional(), { description: "Filter by label (key=value)" }),
    "project-id": option(z.string().optional(), {
      description: "Project ID (default: $ORCA_PROJECT_ID, else .orchestra/project.json)",
    }),
    tree: option(z.boolean().default(false), { description: "Show as dependency tree", argumentKind: "flag" }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);

    const query: Record<string, string> = {};
    if (flags.status) query.status = flags.status;
    if (flags.role) query.role = flags.role;
    if (flags.label) query.label = flags.label;
    query.projectId = flags["project-id"] || cfg.projectId;

    const result = await request(cfg.apiUrl, "/api/tasks", { token: cfg.token, query });

    if (flags.tree) {
      printTree(result);
    } else {
      print(result, {
        columns: ["id", "title", "status", "roleId", "priority"],
        headers: { id: "ID", roleId: "ROLE" },
      });
    }
  },
});

const get = defineCommand({
  name: "get",
  description: "Get task details — usage: orca task get <id>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");
    const result = await request(cfg.apiUrl, `/api/tasks/${id}`, { token: cfg.token });
    print(result);
  },
});

const update = defineCommand({
  name: "update",
  description: "Update task fields — usage: orca task update <id> [--status ready]",
  options: {
    status: option(z.string().optional(), {
      description: "New status (ready, completed, pending, inreview, etc.)",
    }),
    title: option(z.string().optional(), { description: "New title" }),
    description: option(z.string().optional(), { description: "New description (agent prompt)" }),
    role: option(z.string().optional(), { description: "New role (engineer, architect, etc.)" }),
    mode: option(z.string().optional(), { description: "Execution mode: auto-continue or wait-for-human" }),
    priority: option(z.coerce.number().optional(), { description: "Priority (lower = higher priority)" }),
    "project-id": option(z.string().optional(), {
      description: "Move task to project (id or name via API); only Pending/Ready/Failed tasks",
    }),
    ...baseOptions,
  },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");

    const body: Record<string, string | number> = {};
    if (flags.status !== undefined) body.status = flags.status;
    if (flags.title !== undefined) body.title = flags.title;
    if (flags.description !== undefined) body.description = flags.description;
    if (flags.role !== undefined) body.roleId = flags.role;
    if (flags.mode !== undefined) body.mode = flags.mode;
    if (flags.priority !== undefined) body.priority = flags.priority;
    if (flags["project-id"] !== undefined) body.projectId = flags["project-id"];

    if (Object.keys(body).length === 0) {
      error("Provide at least one field to update (--status, --title, --description, --role, --mode, --priority, --project-id).", 2);
    }

    const result = await request(cfg.apiUrl, `/api/tasks/${id}`, {
      method: "PATCH",
      body,
      token: cfg.token,
    });
    print(result);
    success(`Task ${id} updated${result.status ? ` → ${result.status}` : ""}`);
  },
});

const run = defineCommand({
  name: "run",
  description: "Start a sandbox job for a ready or failed task — usage: orca task run <id>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");
    const result = await request(cfg.apiUrl, `/api/tasks/${id}/run`, { method: "POST", token: cfg.token });
    print(result);
    success(`Job started for task ${id}: ${result.job?.id ?? "unknown"}`);
  },
});

const approve = defineCommand({
  name: "approve",
  description: "Approve a wait-for-human task and return it to Ready — usage: orca task approve <id>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");
    const result = await request(cfg.apiUrl, `/api/tasks/${id}/approve`, { method: "POST", token: cfg.token });
    print(result);
    success(`Task ${id} approved → Ready`);
  },
});

const jobs = defineCommand({
  name: "jobs",
  description: "List jobs that ran for a task — usage: orca task jobs <id>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");
    const result = await request(cfg.apiUrl, `/api/tasks/${id}/jobs`, { token: cfg.token });
    print(result, {
      columns: ["id", "status", "model", "createdAt"],
      headers: { id: "JOB", createdAt: "CREATED" },
    });
  },
});

const note = defineCommand({
  name: "note",
  description: "Leave agent notes on a task without changing its status",
  options: {
    "task-id": option(z.string().optional(), { description: "Task ID (default: $ORCA_TASK_ID)" }),
    summary: option(z.string().optional(), { description: "Notes: findings, pass/fail, file paths" }),
    artifact: option(z.array(z.string()).optional(), { description: "Artifact paths or URLs (repeatable)", repeatable: true }),
    append: option(z.boolean().default(false), { description: "Append to existing notes instead of replacing", argumentKind: "flag" }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);

    const taskId = flags["task-id"] || cfg.taskId;
    if (!taskId) error("No task ID. Set ORCA_TASK_ID or pass --task-id.", 2);

    const summary = flags.summary?.trim() ?? "";
    const artifacts = flags.artifact ?? [];
    if (!summary && artifacts.length === 0) error("Provide --summary and/or --artifact.", 2);

    const body = {
      summary: summary || null,
      artifacts: artifacts.length > 0 ? artifacts : null,
      append: flags.append,
    };

    const result = await request(cfg.apiUrl, `/api/tasks/${taskId}/note`, { method: "POST", body, token: cfg.token });
    print(result);
    success(`Notes saved on task ${taskId}`);
  },
});

const complete = defineCommand({
  name: "complete",
  description: "Mark the current task as completed",
  options: {
    "task-id": option(z.string().optional(), { description: "Task ID (default: $ORCA_TASK_ID)" }),
    summary: option(z.string().default(""), { description: "Summary of what was accomplished" }),
    artifact: option(z.array(z.string()).optional(), { description: "Artifact paths or URLs (repeatable)", repeatable: true }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);

    const taskId = flags["task-id"] || cfg.taskId;
    if (!taskId) error("No task ID. Set ORCA_TASK_ID or pass --task-id.", 2);

    const body = {
      summary: flags.summary,
      artifacts: flags.artifact ?? [],
      sessionId: cfg.jobId || null,
    };

    const result = await request(cfg.apiUrl, `/api/tasks/${taskId}/complete`, { method: "POST", body, token: cfg.token });
    print(result);
    success(`Task ${taskId} completed`);
  },
});

const fail = defineCommand({
  name: "fail",
  description: "Mark the current task as failed",
  options: {
    "task-id": option(z.string().optional(), { description: "Task ID (default: $ORCA_TASK_ID)" }),
    reason: option(z.string(), { description: "Reason for failure" }),
    severity: option(z.string().default("rework"), { description: "Severity: rework or redesign" }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);

    const taskId = flags["task-id"] || cfg.taskId;
    if (!taskId) error("No task ID. Set ORCA_TASK_ID or pass --task-id.", 2);

    const body = { reason: flags.reason, severity: flags.severity };

    const result = await request(cfg.apiUrl, `/api/tasks/${taskId}/fail`, { method: "POST", body, token: cfg.token });
    print(result);
    success(`Task ${taskId} marked as failed`);
  },
});

const children = defineCommand({
  name: "children",
  description: "List child tasks of the current task",
  options: {
    "task-id": option(z.string().optional(), { description: "Task ID (default: $ORCA_TASK_ID)" }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);

    const taskId = flags["task-id"] || cfg.taskId;
    if (!taskId) error("No task ID. Set ORCA_TASK_ID or pass --task-id.", 2);

    const result = await request(cfg.apiUrl, "/api/tasks", { token: cfg.token, query: { parentId: taskId } });
    print(result, {
      columns: ["id", "title", "status", "roleId"],
      headers: { id: "ID", roleId: "ROLE" },
    });
  },
});

const wait = defineCommand({
  name: "wait",
  description: "Wait for tasks to complete (polls with backoff) — usage: orca task wait <ids...>",
  options: {
    timeout: option(z.coerce.number().default(300), { description: "Max seconds to wait" }),
    interval: option(z.coerce.number().default(5), { description: "Poll interval (seconds)" }),
    ...baseOptions,
  },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    if (positional.length === 0) error("Missing required argument <ids...>.", 2);

    const timeout = flags.timeout * 1000;
    const interval = flags.interval * 1000;
    const start = Date.now();
    const terminal = new Set(["completed", "failed", "cancelled"]);

    while (Date.now() - start < timeout) {
      const results = await Promise.all(
        positional.map((id) => request(cfg.apiUrl, `/api/tasks/${id}`, { token: cfg.token })),
      );

      const allDone = results.every((t) => terminal.has(t.status?.toLowerCase()));
      if (allDone) {
        print(results, { columns: ["id", "title", "status"] });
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
  },
});

const refreshPr = defineCommand({
  name: "refresh-pr",
  description:
    "Enqueue PR status checks for tasks with open PRs — usage: orca task refresh-pr [--status InReview]",
  options: {
    status: option(z.string().optional(), { description: "Filter by task status (e.g. InReview)" }),
    role: option(z.string().optional(), { description: "Filter by role" }),
    "project-id": option(z.string().optional(), {
      description: "Project ID (default: $ORCA_PROJECT_ID, else .orchestra/project.json)",
    }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const query: Record<string, string> = {};
    if (flags.status) query.status = flags.status;
    if (flags.role) query.roleId = flags.role;
    if (flags["project-id"] || cfg.projectId) query.projectId = flags["project-id"] || cfg.projectId || "";

    const result = await request(cfg.apiUrl, "/api/tasks/refresh-pr", {
      method: "POST",
      token: cfg.token,
      query,
    });
    const enqueued = result?.enqueued ?? 0;
    success(enqueued > 0 ? `PR status check enqueued for ${enqueued} task(s)` : "No open PRs to check");
    print(result);
  },
});

const sweep = defineCommand({
  name: "sweep",
  description:
    "Re-request scheduling for all Ready auto-continue tasks (recovery after lost messages) — usage: orca task sweep",
  options: { ...baseOptions },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const result = await request(cfg.apiUrl, "/api/tasks/schedule-sweep", {
      method: "POST",
      token: cfg.token,
    });
    const enqueued = result?.enqueued ?? 0;
    success(enqueued > 0 ? `Schedule requested for ${enqueued} task(s)` : "No Ready auto-continue tasks to schedule");
  },
});

export default defineGroup({
  name: "task",
  description: "Manage tasks (create, list, get, update, complete, fail, children, wait)",
  commands: [create, list, get, update, run, approve, jobs, note, complete, fail, children, wait, refreshPr, sweep],
});

/** Print tasks as an indented dependency tree. */
function printTree(tasks: any[]): void {
  const byParent: Record<string, any[]> = {};
  for (const t of tasks) {
    const pid = t.parentId || "__root__";
    if (!byParent[pid]) byParent[pid] = [];
    byParent[pid].push(t);
  }

  function walk(parentId: string, indent: string): void {
    const childList = byParent[parentId] || [];
    for (const t of childList) {
      const statusIcon =
        t.status === "completed"
          ? "✓"
          : t.status === "failed"
            ? "✗"
            : t.status === "running" || t.status === "assigned"
              ? "▶"
              : t.status === "ready"
                ? "○"
                : "·";
      console.log(`${indent}${statusIcon} ${t.id} ${t.title} [${t.status}]`);
      walk(t.id, indent + "  ");
    }
  }

  const ids = new Set(tasks.map((t) => t.id));
  const roots = tasks.filter((t) => !t.parentId || !ids.has(t.parentId));
  for (const r of roots) {
    const statusIcon = r.status === "completed" ? "✓" : r.status === "failed" ? "✗" : "○";
    console.log(`${statusIcon} ${r.id} ${r.title} [${r.status}]`);
    walk(r.id, "  ");
  }
}
