import { defineCommand } from "@bunli/core";
import { getConfig, persistApiUrl } from "../lib/config.ts";
import { login } from "../lib/auth.ts";
import { error } from "../lib/output.ts";
import { baseOptions } from "../lib/options.ts";

export default defineCommand({
  name: "login",
  description: "Authenticate with Entra ID via device code flow (tokens cached at ~/.orca/token-cache.json)",
  options: { ...baseOptions },
  handler: async ({ flags }) => {
    const cfg = getConfig(flags);
    if (!cfg.apiUrl) error("No API URL. Set ORCA_API_URL or pass --api-url.", 2);

    try {
      process.stdout.write("Starting device code authentication...\n");
      const result = await login(cfg.apiUrl);
      const display = result.account?.name || result.account?.username || "unknown";
      persistApiUrl(cfg.apiUrl);
      console.log(`✓ Logged in as ${display} (API ${cfg.apiUrl} saved to ~/.orca/config.json)`);
    } catch (err) {
      error(`Login failed: ${(err as Error).message}`, 1);
    }
  },
});
