"use strict";

const { getConfig } = require("../lib/config");
const { print } = require("../lib/output");

function registerWhoamiCommand(program) {
  program
    .command("whoami")
    .description("Show current agent identity and context")
    .addHelpText(
      "after",
      `
Shows the environment context injected by the Orchestra orchestrator.

Examples:
  orca whoami`
    )
    .action(() => {
      const cfg = getConfig(program.opts());

      const identity = {
        jobId: cfg.jobId || "(not set)",
        taskId: cfg.taskId || "(not set)",
        projectId: cfg.projectId || "(not set)",
        role: cfg.role || "(not set)",
        apiUrl: cfg.apiUrl || "(not set)",
      };

      // Try to detect git branch
      try {
        const { execSync } = require("child_process");
        identity.branch = execSync("git rev-parse --abbrev-ref HEAD 2>/dev/null", {
          encoding: "utf8",
        }).trim();
      } catch {
        identity.branch = "(not in a git repo)";
      }

      // Try to detect repo URL
      try {
        const { execSync } = require("child_process");
        identity.repoUrl = execSync("git remote get-url origin 2>/dev/null", {
          encoding: "utf8",
        }).trim();
      } catch {
        identity.repoUrl = "(no remote)";
      }

      print(identity, { format: program.opts().format });
    });
}

module.exports = { registerWhoamiCommand };
