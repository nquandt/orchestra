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
