"use strict";

const { logout } = require("../lib/auth");
const { error } = require("../lib/output");

function registerLogoutCommand(program) {
  program
    .command("logout")
    .description("Clear stored Entra ID credentials")
    .addHelpText(
      "after",
      `
Removes the cached token from ~/.orca/token-cache.json.
The next command that requires authentication will prompt you to run orca login.

Examples:
  orca logout`
    )
    .action(async () => {
      try {
        await logout();
        console.log("✓ Logged out. Run 'orca login' to authenticate again.");
      } catch (err) {
        error(`Logout failed: ${err.message}`, 1);
      }
    });
}

module.exports = { registerLogoutCommand };
