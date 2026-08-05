import { defineCommand, defineGroup, option } from "@bunli/core";
import { z } from "zod";
import { DEFAULT_MODEL } from "../lib/config.ts";
import { runOrcaCommand } from "../lib/orca-commands.ts";
import { request } from "../lib/api.ts";
import { print, error, success } from "../lib/output.ts";
import { baseOptions, requirePositional, resolveConfig } from "../lib/options.ts";

const list = defineCommand({
  name: "list",
  description: "List jobs",
  options: { ...baseOptions },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    await runOrcaCommand("job", "list", cfg);
  },
});

const events = defineCommand({
  name: "events",
  description: "List persisted events for a job (git, handoff, PR, lifecycle) — usage: orca job events <id>",
  options: {
    type: option(z.string().optional(), { description: "Filter by event type (e.g. git.branch-pushed)" }),
    ...baseOptions,
  },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");

    let result = await request(cfg.apiUrl, `/api/jobs/${id}/event-log`, { token: cfg.token });
    if (!Array.isArray(result)) {
      const params = new URLSearchParams({ jobId: id, limit: "500" });
      if (flags.type) params.set("eventType", flags.type);
      result = await request(cfg.apiUrl, `/api/events?${params}`, { token: cfg.token });
    }
    const filtered = flags.type ? result.filter((e: any) => e.eventType === flags.type) : result;
    print(filtered, {
      columns: ["createdAt", "eventType", "id"],
      headers: { createdAt: "TIME", eventType: "EVENT", id: "ID" },
    });
  },
});

const reconcile = defineCommand({
  name: "reconcile",
  description: "Heal job status from persisted events and attempt auto-PR — usage: orca job reconcile <id>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");

    const result = await request(cfg.apiUrl, `/api/jobs/${id}/reconcile`, { method: "POST", token: cfg.token });
    if (result.reconciled) {
      success(`Job ${id} reconciled → ${result.job?.status ?? "unknown"}`);
    } else {
      print(result);
    }
    if (result.prUrl) success(`PR: ${result.prUrl}`);
  },
});

const refreshPr = defineCommand({
  name: "refresh-pr",
  description: "Enqueue a PR status check (merged/closed) for a completed job — usage: orca job refresh-pr <id>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");

    await request(cfg.apiUrl, `/api/jobs/${id}/refresh-pr`, { method: "POST", token: cfg.token });
    success(`PR status check enqueued for job ${id}`);
  },
});

const prComment = defineCommand({
  name: "pr-comment",
  description: "Post a comment on a job's pull request — usage: orca job pr-comment <id> --body \"...\" | --body-file <path>",
  options: {
    body: option(z.string().optional(), { description: "Comment body (markdown)" }),
    "body-file": option(z.string().optional(), { description: "Read comment body from a file" }),
    ...baseOptions,
  },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");

    let body = flags.body;
    if (!body && flags["body-file"]) body = await Bun.file(flags["body-file"]).text();
    if (!body?.trim()) error("Provide --body or --body-file", 1);

    const result = await request(cfg.apiUrl, `/api/jobs/${id}/pr/comment`, {
      method: "POST",
      token: cfg.token,
      body: { body },
    });
    success(`Comment posted on ${result.prUrl}`);
  },
});

const mergePr = defineCommand({
  name: "merge-pr",
  description: "Merge a job's pull request — usage: orca job merge-pr <id> [--message \"...\"]",
  options: {
    message: option(z.string().optional(), { description: "Merge commit message" }),
    ...baseOptions,
  },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");

    // Requires the pr.merge capability. Agent identities are default-deny, so an agent without it
    // gets a 403 here no matter what its task role says.
    const result = await request(cfg.apiUrl, `/api/jobs/${id}/pr/merge`, {
      method: "POST",
      token: cfg.token,
      body: { commitMessage: flags.message },
    });
    success(`Merged ${result.prUrl}${result.mergeCommitSha ? ` (${result.mergeCommitSha})` : ""}`);
  },
});

const inspect = defineCommand({
  name: "inspect",
  description: "Job + git/PR diagnostics (why auto-PR did or did not run) — usage: orca job inspect <id>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");
    const result = await request(cfg.apiUrl, `/api/jobs/${id}/diagnostics`, { token: cfg.token });
    print(result);
  },
});

const status = defineCommand({
  name: "status",
  description: "Get job status (default: current job) — usage: orca job status [id]",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    await runOrcaCommand("job", "status", cfg, positional);
  },
});

const create = defineCommand({
  name: "create",
  description: "Create and submit a new job",
  options: {
    repo: option(z.string(), { description: "Repository URL" }),
    prompt: option(z.string(), { description: "Task prompt for the agent" }),
    branch: option(z.string().default("__default__"), { description: "Branch (__default__: auto-detect from remote)" }),
    model: option(z.string().default(DEFAULT_MODEL), { description: "Model to use" }),
    credential: option(z.string().optional(), { description: "Git credential name" }),
    // Deliberately a free string, not a z.enum: the API stores what it is given and the
    // worker fails an id its image cannot run. Validating here would mean this CLI had
    // to know what is installed in an image it does not choose.
    harness: option(z.string().optional(), {
      description: "Agent harness (default: the built-in 'orca'). Unknown ids fail at the worker.",
    }),
    mode: option(z.enum(["agent", "plan", "ask"]).optional(), {
      description: "Agent mode: agent (full tools), plan (read-only + plan), ask (read-only)",
    }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const result = await request(cfg.apiUrl, "/api/jobs", {
      method: "POST",
      token: cfg.token,
      body: {
        repoUrl: flags.repo,
        prompt: flags.prompt,
        branch: flags.branch,
        model: flags.model,
        credentialName: flags.credential,
        harness: flags.harness,
        agentMode: flags.mode,
      },
    });
    print(result);
  },
});

const wait = defineCommand({
  name: "wait",
  description: "Poll a job until it reaches a terminal state — usage: orca job wait <id>",
  options: {
    timeout: option(z.coerce.number().default(120), { description: "Max wait time in seconds" }),
    interval: option(z.coerce.number().default(3), { description: "Poll interval in seconds" }),
    ...baseOptions,
  },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");

    const timeout = flags.timeout * 1000;
    const interval = flags.interval * 1000;
    const deadline = Date.now() + timeout;
    const terminal = ["Completed", "Failed", "Cancelled"];

    process.stderr.write(`Waiting for job ${id}...\n`);
    while (Date.now() < deadline) {
      const result = await request(cfg.apiUrl, `/api/jobs/${id}`, { token: cfg.token });
      if (terminal.includes(result.status)) {
        print(result);
        process.exit(result.status === "Completed" ? 0 : 1);
      }
      process.stderr.write(`  status=${result.status}\n`);
      await new Promise((r) => setTimeout(r, interval));
    }
    error(`Timed out after ${flags.timeout}s waiting for job ${id}`, 1);
  },
});

const cancel = defineCommand({
  name: "cancel",
  description: "Cancel a running job — usage: orca job cancel <id>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");
    const result = await request(cfg.apiUrl, `/api/jobs/${id}`, { method: "DELETE", token: cfg.token });
    print(result);
  },
});

const continueCmd = defineCommand({
  name: "continue",
  description: "Start a new job continuing from a completed/failed job on the same branch — usage: orca job continue <id>",
  options: {
    prompt: option(z.string().optional(), { description: "Additional instructions for the continuation" }),
    model: option(z.string().optional(), { description: "Model override" }),
    ...baseOptions,
  },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");

    const result = await request(cfg.apiUrl, `/api/jobs/${id}/continue`, {
      method: "POST",
      token: cfg.token,
      body: {
        prompt: flags.prompt,
        model: flags.model,
      },
    });
    print(result);
    const newId = result.job?.id ?? result.id;
    if (newId) success(`Continuation job started: ${newId} (from ${id})`);
  },
});

export default defineGroup({
  name: "job",
  description: "Manage jobs (list, status, events, inspect, cancel)",
  commands: [list, events, reconcile, refreshPr, prComment, mergePr, inspect, status, create, continueCmd, wait, cancel],
});
