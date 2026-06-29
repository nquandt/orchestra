"use strict";

const { Command } = require("commander");
const { getConfig, validateConfig, DEFAULT_MODEL } = require("../lib/config");
const { request } = require("../lib/api");
const { print, error, success } = require("../lib/output");

function registerJobCommands(program) {
  const job = program
    .command("job")
    .description("Manage jobs (list, status, cancel)");

  // ── job list ──────────────────────────────────────────────────────────────
  job
    .command("list")
    .description("List jobs")
    .addHelpText("after", "\nExamples:\n  orca job list")
    .action(async () => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const result = await request(cfg.apiUrl, "/api/jobs", {
        token: cfg.token,
      });
      print(result, {
        format: program.opts().format,
        columns: ["id", "status", "gitCommitSha", "prUrl", "model", "createdAt"],
        headers: { createdAt: "CREATED", gitCommitSha: "COMMIT", prUrl: "PR" },
      });
    });

  // ── job events ────────────────────────────────────────────────────────────
  job
    .command("events <id>")
    .description("List persisted events for a job (git, handoff, PR, lifecycle)")
    .option("--type <eventType>", "Filter by event type (e.g. git.branch-pushed)")
    .addHelpText(
      "after",
      "\nExamples:\n  orca job events d4980e127dae\n  orca job events d4980e127dae --type pr.failed"
    )
    .action(async (id, opts) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      let result = await request(cfg.apiUrl, `/api/jobs/${id}/event-log`, {
        token: cfg.token,
      });
      if (!Array.isArray(result)) {
        const params = new URLSearchParams({ jobId: id, limit: "500" });
        if (opts.type) params.set("eventType", opts.type);
        result = await request(cfg.apiUrl, `/api/events?${params}`, {
          token: cfg.token,
        });
      }
      const filtered = opts.type
        ? result.filter((e) => e.eventType === opts.type)
        : result;
      print(filtered, {
        format: program.opts().format,
        columns: ["createdAt", "eventType", "id"],
        headers: { createdAt: "TIME", eventType: "EVENT", id: "ID" },
      });
    });

  // ── job reconcile ─────────────────────────────────────────────────────────
  job
    .command("reconcile <id>")
    .description("Heal job status from persisted events and attempt auto-PR")
    .addHelpText("after", "\nExamples:\n  orca job reconcile e875674a75c7")
    .action(async (id) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const result = await request(cfg.apiUrl, `/api/jobs/${id}/reconcile`, {
        method: "POST",
        token: cfg.token,
      });
      if (result.reconciled) {
        success(`Job ${id} reconciled → ${result.job?.status ?? "unknown"}`);
      } else {
        print(result, { format: program.opts().format });
      }
      if (result.prUrl) success(`PR: ${result.prUrl}`);
    });

  // ── job refresh-pr ────────────────────────────────────────────────────────
  job
    .command("refresh-pr <id>")
    .description("Enqueue a PR status check (merged/closed) for a completed job")
    .addHelpText("after", "\nExamples:\n  orca job refresh-pr d4980e127dae")
    .action(async (id) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      await request(cfg.apiUrl, `/api/jobs/${id}/refresh-pr`, {
        method: "POST",
        token: cfg.token,
      });
      success(`PR status check enqueued for job ${id}`);
    });

  // ── job inspect ───────────────────────────────────────────────────────────
  job
    .command("inspect <id>")
    .description("Job + git/PR diagnostics (why auto-PR did or did not run)")
    .addHelpText("after", "\nExamples:\n  orca job inspect d4980e127dae")
    .action(async (id) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const result = await request(cfg.apiUrl, `/api/jobs/${id}/diagnostics`, {
        token: cfg.token,
      });
      print(result, { format: program.opts().format });
    });

  // ── job status ────────────────────────────────────────────────────────────
  job
    .command("status [id]")
    .description("Get job status (default: current job)")
    .addHelpText(
      "after",
      "\nExamples:\n  orca job status\n  orca job status abc123"
    )
    .action(async (id) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const jobId = id || cfg.jobId;
      if (!jobId) error("No job ID. Set ORCA_JOB_ID or pass an ID argument.", 2);

      const result = await request(cfg.apiUrl, `/api/jobs/${jobId}`, {
        token: cfg.token,
      });
      print(result, { format: program.opts().format });
    });

  // ── job create ────────────────────────────────────────────────────────────
  job
    .command("create")
    .description("Create and submit a new job")
    .requiredOption("--repo <url>", "Repository URL")
    .requiredOption("--prompt <text>", "Task prompt for the agent")
    .option("--branch <branch>", "Branch (default: auto-detect from remote)", "default")
    .option("--model <model>", "Model to use", DEFAULT_MODEL)
    .option("--credential <name>", "Git credential name")
    .addHelpText("after", `
Examples:
  orca job create --repo https://github.com/nquandt/orchestra --prompt "reply HELLO"
  orca job create --repo https://github.com/nquandt/orchestra --prompt "Add tests" --credential "Personal GitHub"`)
    .action(async (opts) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const result = await request(cfg.apiUrl, "/api/jobs", {
        method: "POST",
        token: cfg.token,
        body: {
          repoUrl: opts.repo,
          prompt: opts.prompt,
          branch: opts.branch,
          model: opts.model,
          credentialName: opts.credential,
        },
      });
      print(result, { format: program.opts().format });
    });

  // ── job wait ──────────────────────────────────────────────────────────────
  job
    .command("wait <id>")
    .description("Poll a job until it reaches a terminal state")
    .option("--timeout <seconds>", "Max wait time in seconds", "120")
    .option("--interval <seconds>", "Poll interval in seconds", "3")
    .addHelpText("after", "\nExamples:\n  orca job wait abc123\n  orca job wait abc123 --timeout 60")
    .action(async (id, opts) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const timeout = parseInt(opts.timeout) * 1000;
      const interval = parseInt(opts.interval) * 1000;
      const deadline = Date.now() + timeout;
      const terminal = ["Completed", "Failed", "Cancelled"];

      process.stderr.write(`Waiting for job ${id}...\n`);
      while (Date.now() < deadline) {
        const result = await request(cfg.apiUrl, `/api/jobs/${id}`, { token: cfg.token });
        if (terminal.includes(result.status)) {
          print(result, { format: program.opts().format });
          process.exit(result.status === "Completed" ? 0 : 1);
        }
        process.stderr.write(`  status=${result.status}\n`);
        await new Promise(r => setTimeout(r, interval));
      }
      error(`Timed out after ${opts.timeout}s waiting for job ${id}`, 1);
    });

  // ── job cancel ────────────────────────────────────────────────────────────
  job
    .command("cancel <id>")
    .description("Cancel a running job")
    .addHelpText("after", "\nExamples:\n  orca job cancel abc123")
    .action(async (id) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const result = await request(cfg.apiUrl, `/api/jobs/${id}`, {
        method: "DELETE",
        token: cfg.token,
      });
      print(result, { format: program.opts().format });
    });
}

module.exports = { registerJobCommands };
