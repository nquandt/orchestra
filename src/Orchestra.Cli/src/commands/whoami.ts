import { execSync } from "node:child_process";
import { defineCommand } from "@bunli/core";
import { getConfig } from "../lib/config.ts";
import { resolveProjectContext } from "../lib/local-project.ts";
import { getCachedAccount, resolveToken } from "../lib/auth.ts";
import { request } from "../lib/api.ts";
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

    // Tenant, teams, and roles come from the API rather than from local state — they are the
    // server's answer to "what can I actually reach", and a stale local guess would be worse than
    // nothing. Best-effort: whoami must still work offline, or when the token has expired.
    if (cfg.apiUrl) {
      try {
        const me: any = await request(cfg.apiUrl, "/api/me", { token: cfg.token });
        if (me?.tenant) identity.tenant = `${me.tenant.name} (${me.tenant.slug}) [${me.tenant.mode}/${me.tenant.status}]`;
        if (me?.principalId) identity.principalId = me.principalId;
        identity.teams = Array.isArray(me?.teams) && me.teams.length
          ? me.teams.map((t: any) => `${t.slug}:${t.role}`).join(", ")
          : "(none)";
        if (Array.isArray(me?.capabilities) && me.capabilities.length)
          identity.capabilities = me.capabilities.join(", ");
      } catch {
        identity.tenant = "(unavailable — not authenticated or API unreachable)";
      }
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
