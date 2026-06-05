"use strict";

const { getConfig } = require("../lib/config");
const { login } = require("../lib/auth");
const { error } = require("../lib/output");

function registerLoginCommand(program) {
  program
    .command("login")
    .description("Authenticate with Entra ID via device code flow")
    .addHelpText(
      "after",
      `
Opens a device code authentication flow. You will be prompted to visit
https://microsoft.com/devicelogin and enter a one-time code to complete
sign-in in your browser.

Tokens are cached at ~/.orca/token-cache.json and refreshed automatically
on subsequent commands. You only need to run this once per machine.

For worker sandboxes the orchestrator injects ORCA_TOKEN automatically —
orca login is only needed for human users running the CLI directly.

Examples:
  orca login
  orca --api-url https://orchestra.example.com login`
    )
    .action(async () => {
      const cfg = getConfig(program.opts());
      if (!cfg.apiUrl) error("No API URL. Set ORCA_API_URL or pass --api-url.", 2);

      try {
        process.stdout.write("Starting device code authentication...\n");
        const result = await login(cfg.apiUrl);
        const display = result.account?.name || result.account?.username || "unknown";
        console.log(`✓ Logged in as ${display}`);
      } catch (err) {
        error(`Login failed: ${err.message}`, 1);
      }
    });
}

module.exports = { registerLoginCommand };
