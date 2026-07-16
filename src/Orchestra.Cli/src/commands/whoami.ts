import { execSync } from "node:child_process";
import { defineCommand } from "@bunli/core";
import { getConfig } from "../lib/config.ts";
import { resolveProjectContext } from "../lib/local-project.ts";
import { getCachedAccount, resolveToken } from "../lib/auth.ts";
import { print } from "../lib/output.ts";
import { baseOptions } from "../lib/options.ts";

export default defineCommand({
  name: "whoami",
  description: "Show current agent identity and context (env + authenticated Entra identity)",
  options: { ...baseOptions },
  handler: async ({ flags }) => {
    const cfg = getConfig(flags);

    const projectCtx = resolveProjectContext();
    const identity: Record<string, string> = {
      jobId: cfg.jobId || "(not set)",
      taskId: cfg.taskId || "(not set)",
      projectId: cfg.projectId || "(not set)",
      projectSource:
        projectCtx.source === "env"
          ? "ORCA_PROJECT_ID env"
          : projectCtx.source === "local"
            ? `.orchestra/project.json`
            : "(not set)",
      role: cfg.role || "(not set)",
      apiUrl: cfg.apiUrl || "(not set)",
    };
    if (projectCtx.projectName) identity.projectName = projectCtx.projectName;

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

    try {
      identity.branch = execSync("git rev-parse --abbrev-ref HEAD 2>/dev/null", { encoding: "utf8" }).trim();
    } catch {
      identity.branch = "(not in a git repo)";
    }

    try {
      identity.repoUrl = execSync("git remote get-url origin 2>/dev/null", { encoding: "utf8" }).trim();
    } catch {
      identity.repoUrl = "(no remote)";
    }

    print(identity);
  },
});
