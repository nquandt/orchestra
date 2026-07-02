/**
 * Loads Foundry connection config, resolved in order: a project-local file in
 * cwd, then a global fallback under ~/.orca (this repo's own config home —
 * matches the orca CLI's ~/.orca/token-cache.json — not pi's ~/.pi, which
 * @orchestra/agent has no relationship to). Env vars (FOUNDRY_*) override file
 * values when present, so the worker container can run without a config file
 * on disk at all.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

export type FoundryAuth =
  | { type: "api-key"; apiKey: string }
  | { type: "azure-identity" };

export interface FoundryRateLimitConfig {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  onRateLimited?: (info: { attempt: number; delayMs: number; error: string }) => void | Promise<void>;
}

export interface FoundryConfig {
  resourceId: string;
  projectId: string;
  auth: FoundryAuth;
  rateLimit?: FoundryRateLimitConfig;
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const parsed = parseInt(raw ?? String(fallback), 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

const CONFIG_FILENAME = "azure-foundry.config.json";

function readConfigFile(): Partial<FoundryConfig> | null {
  const candidates = [
    resolve(process.cwd(), CONFIG_FILENAME),
    resolve(homedir(), ".orca", CONFIG_FILENAME),
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      return JSON.parse(readFileSync(p, "utf-8"));
    }
  }
  return null;
}

export function loadFoundryConfig(): FoundryConfig {
  const fromFile = readConfigFile();

  const resourceId = process.env.FOUNDRY_RESOURCE_ID || fromFile?.resourceId;
  const projectId = process.env.FOUNDRY_PROJECT_ID || fromFile?.projectId || "";

  if (!resourceId) {
    throw new Error(
      `Foundry config not found. Set FOUNDRY_RESOURCE_ID (+ FOUNDRY_PROJECT_ID) or create ` +
        `${CONFIG_FILENAME} in the current directory or ~/.orca/${CONFIG_FILENAME}`,
    );
  }

  const authType = process.env.FOUNDRY_AUTH_TYPE || fromFile?.auth?.type || "azure-identity";
  const apiKey = process.env.FOUNDRY_API_KEY || (fromFile?.auth as { apiKey?: string } | undefined)?.apiKey;

  const auth: FoundryAuth =
    authType === "api-key" && apiKey ? { type: "api-key", apiKey } : { type: "azure-identity" };

  return {
    resourceId,
    projectId,
    auth,
    rateLimit: {
      maxRetries: intEnv("JOB_RATE_LIMIT_MAX_RETRIES", 30),
      baseDelayMs: intEnv("JOB_RATE_LIMIT_BASE_DELAY_MS", 8000),
      maxDelayMs: intEnv("JOB_RATE_LIMIT_MAX_DELAY_MS", 90000),
    },
  };
}
