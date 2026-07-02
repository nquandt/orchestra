import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { error } from "../lib/output.ts";
import { ask, choose, confirm, isInteractive } from "../lib/prompt.ts";
import {
  FOUNDRY_CONFIG_PATH,
  readFoundryConfigFile,
  writeFoundryConfigFile,
  type FoundryConfigFile,
} from "../lib/foundry-config-file.ts";

function configFromFlags(flags: {
  "resource-id"?: string;
  "project-id"?: string;
  "auth-type"?: string;
  "api-key"?: string;
}): FoundryConfigFile | null {
  const resourceId = flags["resource-id"]?.trim();
  if (!resourceId) return null;

  const projectId = flags["project-id"]?.trim() ?? "";
  const authType = flags["auth-type"]?.trim().toLowerCase() ?? "azure-identity";

  if (authType === "api-key") {
    const apiKey = flags["api-key"]?.trim();
    if (!apiKey) {
      error("--api-key is required when --auth-type is api-key", 2);
    }
    return { resourceId, projectId, auth: { type: "api-key", apiKey } };
  }

  if (authType !== "azure-identity") {
    error('--auth-type must be "api-key" or "azure-identity"', 2);
  }

  return { resourceId, projectId, auth: { type: "azure-identity" } };
}

async function configFromPrompt(existing: FoundryConfigFile | null): Promise<FoundryConfigFile> {
  console.log("Configure Azure AI Foundry for orca agent (saved globally).\n");

  const resourceId = await ask(
    "Foundry resource name (FOUNDRY_RESOURCE_ID)",
    existing?.resourceId,
  );
  if (!resourceId) error("Resource name is required", 2);

  const projectId = await ask(
    "Foundry project id (FOUNDRY_PROJECT_ID, optional)",
    existing?.projectId,
  );

  const defaultAuth =
    existing?.auth.type === "api-key" ? 1 : 0;
  const authChoice = await choose(
    "Authentication method:",
    [
      "azure-identity — use az login / DefaultAzureCredential (recommended locally)",
      "api-key — static key (matches worker sandbox setup)",
    ],
    defaultAuth,
  );

  if (authChoice === 0) {
    return { resourceId, projectId, auth: { type: "azure-identity" } };
  }

  const existingKey =
    existing?.auth.type === "api-key" ? existing.auth.apiKey : undefined;
  const apiKey = await ask(
    "Foundry API key (input is visible)",
    existingKey,
  );
  if (!apiKey) error("API key is required for api-key auth", 2);
  return { resourceId, projectId, auth: { type: "api-key", apiKey } };
}

export default defineCommand({
  name: "login",
  description:
    "Set up Foundry credentials interactively (~/.orca/azure-foundry.config.json)",
  options: {
    "resource-id": option(z.string().optional(), {
      description: "Foundry resource name (non-interactive)",
    }),
    "project-id": option(z.string().optional(), {
      description: "Foundry project id (non-interactive)",
    }),
    "auth-type": option(z.enum(["api-key", "azure-identity"]).optional(), {
      description: "Auth type (default: azure-identity)",
    }),
    "api-key": option(z.string().optional(), {
      description: "Foundry API key (required when --auth-type is api-key)",
    }),
    force: option(z.boolean().default(false), {
      description: "Overwrite existing config without prompting",
      argumentKind: "flag",
    }),
  },
  handler: async ({ flags }) => {
    const existing = readFoundryConfigFile();
    const fromFlags = configFromFlags(flags);

    let config: FoundryConfigFile;
    if (fromFlags) {
      config = fromFlags;
    } else if (isInteractive()) {
      config = await configFromPrompt(existing);
    } else {
      error(
        "Non-interactive mode requires --resource-id (and --api-key when using api-key auth)",
        2,
      );
    }

    if (existing && !flags.force && isInteractive() && !fromFlags) {
      const ok = await confirm(`Overwrite ${FOUNDRY_CONFIG_PATH}?`, true);
      if (!ok) {
        console.log("Cancelled.");
        return;
      }
    }

    writeFoundryConfigFile(config);
    console.log(`\n✓ Wrote ${FOUNDRY_CONFIG_PATH}`);
    console.log(`  resourceId: ${config.resourceId}`);
    console.log(`  projectId: ${config.projectId || "(empty)"}`);
    console.log(`  auth: ${config.auth.type}`);

    if (config.auth.type === "azure-identity") {
      console.log("\nNext: run az login, then try:");
    } else {
      console.log("\nNext: try:");
    }
    console.log('  orca agent run --prompt "list files in this directory"');
  },
});
