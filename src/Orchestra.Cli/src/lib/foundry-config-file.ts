/**
 * Read/write ~/.orca/azure-foundry.config.json (same shape as @orchestra/agent).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { FoundryAuth, FoundryConfig } from "@orchestra/agent";

export const ORCA_DIR = join(homedir(), ".orca");
export const FOUNDRY_CONFIG_PATH = join(ORCA_DIR, "azure-foundry.config.json");

export interface FoundryConfigFile {
  resourceId: string;
  projectId: string;
  auth: FoundryAuth;
}

export function readFoundryConfigFile(): FoundryConfigFile | null {
  if (!existsSync(FOUNDRY_CONFIG_PATH)) return null;
  try {
    const parsed = JSON.parse(readFileSync(FOUNDRY_CONFIG_PATH, "utf8")) as Partial<FoundryConfigFile>;
    if (!parsed.resourceId || !parsed.auth?.type) return null;
    return {
      resourceId: parsed.resourceId,
      projectId: parsed.projectId ?? "",
      auth: parsed.auth,
    };
  } catch {
    return null;
  }
}

export function writeFoundryConfigFile(config: FoundryConfigFile): void {
  mkdirSync(dirname(FOUNDRY_CONFIG_PATH), { recursive: true });
  const body: Pick<FoundryConfig, "resourceId" | "projectId" | "auth"> = {
    resourceId: config.resourceId,
    projectId: config.projectId,
    auth: config.auth,
  };
  writeFileSync(FOUNDRY_CONFIG_PATH, `${JSON.stringify(body, null, 2)}\n`, "utf8");
}
