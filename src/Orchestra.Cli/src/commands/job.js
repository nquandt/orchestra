"use strict";

const { Command } = require("commander");
const { getConfig, validateConfig } = require("../lib/config");
const { request } = require("../lib/api");
const { print, error } = require("../lib/output");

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
        columns: ["id", "status", "model", "prompt", "createdAt"],
        headers: { createdAt: "CREATED" },
      });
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
    .option("--branch <branch>", "Branch", "main")
    .option("--model <model>", "Model to use", "gpt-5.4-nano")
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
