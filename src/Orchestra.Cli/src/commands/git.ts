import { execSync } from "node:child_process";
import { defineCommand, defineGroup, option } from "@bunli/core";
import { z } from "zod";
import { request } from "../lib/api.ts";
import { print, error, success } from "../lib/output.ts";
import { baseOptions, resolveConfig } from "../lib/options.ts";
import { getConfig } from "../lib/config.ts";

/** Execute a shell command synchronously and return trimmed stdout. */
function exec(cmd: string): string {
  return execSync(cmd, { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
}

const branch = defineCommand({
  name: "branch",
  description: "Show current git branch name",
  handler: async () => {
    try {
      print(exec("git rev-parse --abbrev-ref HEAD"), { format: "plain" });
    } catch {
      error("Not in a git repository or git not available");
    }
  },
});

const diff = defineCommand({
  name: "diff",
  description: "Show current diff summary (staged and unstaged)",
  handler: async () => {
    try {
      const stat = exec("git diff --stat HEAD 2>/dev/null || git diff --stat");
      console.log(stat.trim() ? stat : "No changes");
    } catch {
      error("Not in a git repository");
    }
  },
});

const push = defineCommand({
  name: "push",
  description: "Stage, commit, and push current changes. Commits as [orchestra:<taskId>] <message>",
  options: {
    message: option(z.string(), { description: "Commit message" }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    const cfg = getConfig(flags);
    try {
      const statusOut = exec("git status --porcelain");
      if (!statusOut.trim()) {
        success("No changes to commit");
        return;
      }

      exec("git add -A");

      const prefix = cfg.taskId ? `[orchestra:${cfg.taskId}]` : "[orchestra]";
      const fullMessage = `${prefix} ${flags.message}`;
      exec(`git commit -m "${fullMessage.replace(/"/g, '\\"')}"`);

      const currentBranch = exec("git rev-parse --abbrev-ref HEAD");
      exec(`git push origin ${currentBranch}`);

      success(`Pushed to ${currentBranch}`);
    } catch (e) {
      error(`Git push failed: ${(e as Error).message}`);
    }
  },
});

const pr = defineCommand({
  name: "pr",
  description: "Create a pull request from current branch to default branch (via the Orchestra API)",
  options: {
    title: option(z.string().optional(), { description: "PR title" }),
    description: option(z.string().default(""), { description: "PR description" }),
    "job-id": option(z.string().optional(), { description: "Job ID (default: $ORCA_JOB_ID)" }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);

    const jobId = flags["job-id"] || cfg.jobId;
    if (!jobId) error("No job ID. Set ORCA_JOB_ID or pass --job-id.", 2);

    let title = flags.title;
    if (!title) {
      try {
        title = `[Orchestra] ${exec("git rev-parse --abbrev-ref HEAD")}`;
      } catch {
        title = `[Orchestra] Job ${jobId}`;
      }
    }

  // Local git state only matters when inferring branch from the sandbox checkout.
    if (!flags["job-id"]) {
      try {
        const statusOut = exec("git status --porcelain");
        if (statusOut.trim()) {
          error("You have uncommitted changes. Run 'orca git push' first.", 2);
        }
      } catch {}
    }

    const body = { title, description: flags.description };
    const result = await request(cfg.apiUrl, `/api/jobs/${jobId}/pr`, { method: "POST", body, token: cfg.token });
    print(result);
    if (result.url) success(`PR created: ${result.url}`);
  },
});

export default defineGroup({
  name: "git",
  description: "Git helpers (branch, push, pr, diff)",
  commands: [branch, diff, push, pr],
});
