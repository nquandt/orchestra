"use strict";

const { execSync } = require("child_process");
const { getConfig, validateConfig } = require("../lib/config");
const { request } = require("../lib/api");
const { print, error, success } = require("../lib/output");

function registerGitCommands(program) {
  const git = program
    .command("git")
    .description("Git helpers (branch, push, pr, diff)");

  // ── git branch ────────────────────────────────────────────────────────────
  git
    .command("branch")
    .description("Show current git branch name")
    .addHelpText("after", "\nExamples:\n  orca git branch")
    .action(() => {
      try {
        const branch = exec("git rev-parse --abbrev-ref HEAD");
        print(branch, { format: "plain" });
      } catch (e) {
        error("Not in a git repository or git not available");
      }
    });

  // ── git diff ──────────────────────────────────────────────────────────────
  git
    .command("diff")
    .description("Show current diff summary (staged and unstaged)")
    .addHelpText("after", "\nExamples:\n  orca git diff")
    .action(() => {
      try {
        const stat = exec("git diff --stat HEAD 2>/dev/null || git diff --stat");
        if (stat.trim()) {
          console.log(stat);
        } else {
          console.log("No changes");
        }
      } catch {
        error("Not in a git repository");
      }
    });

  // ── git push ──────────────────────────────────────────────────────────────
  git
    .command("push")
    .description("Stage, commit, and push current changes")
    .requiredOption("--message <msg>", "Commit message")
    .addHelpText(
      "after",
      `
Examples:
  orca git push --message "Add settings API endpoints"
  orca git push --message "Fix login bug"

Commits as: [orchestra:<taskId>] <message>
Pushes to the current branch.`
    )
    .action((opts) => {
      const cfg = getConfig(program.opts());

      try {
        // Check for changes
        const status = exec("git status --porcelain");
        if (!status.trim()) {
          success("No changes to commit");
          return;
        }

        // Stage all
        exec("git add -A");

        // Build commit message with task prefix
        const prefix = cfg.taskId ? `[orchestra:${cfg.taskId}]` : "[orchestra]";
        const fullMessage = `${prefix} ${opts.message}`;

        // Commit
        exec(`git commit -m "${fullMessage.replace(/"/g, '\\"')}"`);

        // Push
        const branch = exec("git rev-parse --abbrev-ref HEAD");
        exec(`git push origin ${branch}`);

        success(`Pushed to ${branch}`);
      } catch (e) {
        error(`Git push failed: ${e.message}`);
      }
    });

  // ── git pr ────────────────────────────────────────────────────────────────
  git
    .command("pr")
    .description("Create a pull request from current branch to default branch")
    .option("--title <title>", "PR title")
    .option("--description <desc>", "PR description", "")
    .option("--job-id <id>", "Job ID (default: $ORCA_JOB_ID)")
    .addHelpText(
      "after",
      `
Examples:
  orca git pr --title "Add settings feature"
  orca git pr --title "Fix bug" --description "Fixes the login timeout issue"

Creates PR via the Orchestra API (which calls ADO or GitHub on your behalf).`
    )
    .action(async (opts) => {
      const cfg = getConfig(program.opts());
      const err = validateConfig(cfg);
      if (err) error(err, 2);

      const jobId = opts.jobId || cfg.jobId;
      if (!jobId) error("No job ID. Set ORCA_JOB_ID or pass --job-id.", 2);

      // Auto-detect title from branch/task if not provided
      let title = opts.title;
      if (!title) {
        try {
          const branch = exec("git rev-parse --abbrev-ref HEAD");
          title = `[Orchestra] ${branch}`;
        } catch {
          title = `[Orchestra] Job ${jobId}`;
        }
      }

      // Ensure changes are pushed first
      try {
        const status = exec("git status --porcelain");
        if (status.trim()) {
          error("You have uncommitted changes. Run 'orca git push' first.", 2);
        }
      } catch {}

      const body = {
        title,
        description: opts.description,
      };

      const result = await request(cfg.apiUrl, `/api/jobs/${jobId}/pr`, {
        method: "POST",
        body,
        token: cfg.token,
      });
      print(result, { format: program.opts().format });
      if (result.url) {
        success(`PR created: ${result.url}`);
      }
    });
}

/**
 * Execute a shell command synchronously and return trimmed stdout.
 */
function exec(cmd) {
  return execSync(cmd, { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
}

module.exports = { registerGitCommands };
