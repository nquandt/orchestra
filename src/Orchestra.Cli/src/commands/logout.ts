import { defineCommand } from "@bunli/core";
import { logout } from "../lib/auth.ts";
import { error } from "../lib/output.ts";

export default defineCommand({
  name: "logout",
  description: "Clear stored Entra ID credentials (~/.orca/token-cache.json, ~/.orca/azure-cli-token.json)",
  handler: async () => {
    try {
      await logout();
      console.log("✓ Logged out. Run 'orca login' to authenticate again.");
    } catch (err) {
      error(`Logout failed: ${(err as Error).message}`, 1);
    }
  },
});
