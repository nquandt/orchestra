"use strict";

const { Command } = require("commander");
const { registerTaskCommands } = require("./commands/task");
const { registerJobCommands } = require("./commands/job");
const { registerGitCommands } = require("./commands/git");
const { registerWhoamiCommand } = require("./commands/whoami");
const { registerLoginCommand } = require("./commands/login");
const { registerLogoutCommand } = require("./commands/logout");
const pkg = require("../package.json");

const program = new Command();

program
  .name("orca")
  .version(pkg.version)
  .description("Orchestra CLI — agent-facing command interface for task management, git, and dogfooding")
  .option("--api-url <url>", "Orchestra API URL (default: $ORCA_API_URL)")
  .option("--token <token>", "Auth token (default: $ORCA_TOKEN)")
  .option("--format <format>", "Output format: json, table, plain (default: auto-detect)")
  .addHelpText(
    "after",
    `
Environment Variables:
  ORCA_API_URL      Orchestra API base URL
  ORCA_TOKEN        Auth token for API calls
  ORCA_JOB_ID       Current job ID
  ORCA_TASK_ID      Current task ID (if task-driven)
  ORCA_PROJECT_ID   Current project ID
  ORCA_ROLE         Agent role (engineer, architect, etc.)

Examples:
  orca whoami                                  Show agent identity
  orca login                                   Authenticate via device code
  orca logout                                  Clear stored credentials
  orca task create --title "Fix the bug"       Create a subtask
  orca task complete --summary "Done"          Mark current task completed
  orca git push --message "Add feature"        Commit and push changes
  orca git pr --title "My PR"                  Create a pull request
  orca job list                                List all jobs`
  );

registerTaskCommands(program);
registerJobCommands(program);
registerGitCommands(program);
registerWhoamiCommand(program);
registerLoginCommand(program);
registerLogoutCommand(program);

program.parseAsync(process.argv).catch((err) => {
  console.error(`error: ${err.message}`);
  process.exit(1);
});
