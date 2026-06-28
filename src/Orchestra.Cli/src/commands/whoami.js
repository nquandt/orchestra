"use strict";

const { getConfig } = require("../lib/config");
const { getCachedAccount, resolveToken } = require("../lib/auth");
const { print } = require("../lib/output");

function registerWhoamiCommand(program) {
  program
    .command("whoami")
    .description("Show current agent identity and context")
    .addHelpText(
      "after",
      `
Shows the environment context injected by the Orchestra orchestrator plus
the currently authenticated Entra ID identity (from orca login or ORCA_TOKEN).

Examples:
  orca whoami`
    )
    .action(async () => {
      const cfg = getConfig(program.opts());

      const identity = {
        jobId: cfg.jobId || "(not set)",
        taskId: cfg.taskId || "(not set)",
        projectId: cfg.projectId || "(not set)",
        role: cfg.role || "(not set)",
        apiUrl: cfg.apiUrl || "(not set)",
      };

      if (cfg.token) {
        identity.auth = "(token from ORCA_TOKEN — worker context)";
      } else if (cfg.apiUrl) {
        try {
          const { token, source } = await resolveToken(cfg.apiUrl);
          if (source === "orca-login") {
            const account = await getCachedAccount(cfg.apiUrl);
            identity.auth = account
              ? `${account.name || ""} <${account.username}>`.trim()
              : "(orca login cache)";
          } else if (source === "azure-credential" && token) {
            identity.auth = "(Azure credential — az login / DefaultAzureCredential)";
          } else {
            identity.auth = "(not logged in — run 'orca login' or 'az login')";
          }
        } catch {
          identity.auth = "(unable to resolve credentials)";
        }
      } else {
        identity.auth = "(no API URL configured)";
      }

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
