/**
 * Azure Foundry + pi agent configuration files (ported from entrypoint.sh).
 * Writes /root/.pi/azure-foundry.config.json and /root/.pi/agent/settings.json.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { bootLog } from "./log.js";

function piDir(): string {
  // entrypoint.sh wrote to /root/.pi; honour the actual home dir for portability.
  return join(homedir(), ".pi");
}

export function writeFoundryConfig(): void {
  const resourceId = process.env.FOUNDRY_RESOURCE_ID;
  if (resourceId) {
    const base = piDir();
    mkdirSync(base, { recursive: true });
    const projectId = process.env.FOUNDRY_PROJECT_ID ?? "";
    const authType = process.env.FOUNDRY_AUTH_TYPE;
    const apiKey = process.env.FOUNDRY_API_KEY;

    const config =
      authType === "api-key" && apiKey
        ? { resourceId, projectId, auth: { type: "api-key", apiKey } }
        : { resourceId, projectId, auth: { type: "azure-identity" } };

    writeFileSync(join(base, "azure-foundry.config.json"), JSON.stringify(config, null, 2));
    bootLog(
      `pi-azure-foundry configured (resource: ${resourceId}, auth: ${authType || "azure-identity"})`,
    );
  }

  // Pi settings: always written so the foundry extension package loads.
  const agentDir = join(piDir(), "agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ packages: ["npm:@nquandt/pi-azure-foundry"] }, null, 2),
  );
}
