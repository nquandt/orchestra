import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import {
  DEFAULT_LOCAL_API_URL,
  ORCA_CONFIG_PATH,
  getConfig,
  persistApiUrl,
  readPersistedApiUrl,
} from "../lib/config.ts";

export default defineCommand({
  name: "config",
  description: "Show or set persisted orca configuration (~/.orca/config.json)",
  options: {
    "api-url": option(z.string().optional(), {
      description: "Persist this API URL as the default for all commands",
    }),
  },
  handler: async ({ flags }) => {
    const setUrl = (flags["api-url"] as string | undefined)?.trim();
    if (setUrl) {
      persistApiUrl(setUrl);
      console.log(`✓ API URL saved to ${ORCA_CONFIG_PATH}: ${setUrl.replace(/\/+$/, "")}`);
      return;
    }

    const resolved = getConfig().apiUrl;
    const persisted = readPersistedApiUrl();
    const source = process.env.ORCA_API_URL
      ? "ORCA_API_URL env"
      : persisted
        ? `persisted (${ORCA_CONFIG_PATH})`
        : `default (${DEFAULT_LOCAL_API_URL})`;
    console.log(`API URL: ${resolved}`);
    console.log(`Source:  ${source}`);
    console.log(`\nSet with: orca config --api-url <url>   (or orca login, which persists it)`);
  },
});
