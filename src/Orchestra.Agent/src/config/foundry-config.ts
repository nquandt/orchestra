/**
 * Loads Foundry connection config.
 *
 * **Local** (`orca agent`): `~/.orca/azure-foundry.config.json` from `orca agent login`
 * wins over repo `.env` FOUNDRY_* vars (Bun auto-loads `.env` in cwd).
 *
 * **Worker sandboxes**: injected FOUNDRY_* env vars win (no config file on disk).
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

export type FoundryConfigSource = "env" | "file" | "file+env-fallback";

export interface ResolvedFoundryConfig extends FoundryConfig {
  /** Where resourceId/projectId/auth primarily came from (for diagnostics). */
  source: FoundryConfigSource;
  configPath?: string;
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const parsed = parseInt(raw ?? String(fallback), 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

const CONFIG_FILENAME = "azure-foundry.config.json";

function orcaHome(): string {
  return process.env.HOME || process.env.USERPROFILE || homedir();
}

/** Worker / sandbox containers inject FOUNDRY_* — env must win there. */
export function isSandboxFoundryEnv(): boolean {
  return Boolean(process.env.ORCA_JOB_ID || process.env.JOB_ID);
}

function readConfigFile(): { config: Partial<FoundryConfig>; path: string } | null {
  const globalPath = resolve(orcaHome(), ".orca", CONFIG_FILENAME);
  const localPath = resolve(process.cwd(), CONFIG_FILENAME);
  const candidates = isSandboxFoundryEnv()
    ? [localPath, globalPath]
    : [globalPath, localPath];

  for (const p of candidates) {
    if (existsSync(p)) {
      return { config: JSON.parse(readFileSync(p, "utf-8")), path: p };
    }
  }
  return null;
}

export function loadFoundryConfig(): FoundryConfig {
  return resolveFoundryConfig();
}

export function resolveFoundryConfig(): ResolvedFoundryConfig {
  const fromFile = readConfigFile();
  const file = fromFile?.config;
  const envFirst = isSandboxFoundryEnv();

  const resourceId = envFirst
    ? process.env.FOUNDRY_RESOURCE_ID || file?.resourceId
    : file?.resourceId || process.env.FOUNDRY_RESOURCE_ID;

  const projectId = envFirst
    ? process.env.FOUNDRY_PROJECT_ID || file?.projectId || ""
    : file?.projectId || process.env.FOUNDRY_PROJECT_ID || "";

  if (!resourceId) {
    throw new Error(
      `Foundry config not found. Run orca agent login, or set FOUNDRY_RESOURCE_ID (+ FOUNDRY_PROJECT_ID), ` +
        `or create ${CONFIG_FILENAME} in ~/.orca/ or the current directory.`,
    );
  }

  const authType = envFirst
    ? process.env.FOUNDRY_AUTH_TYPE || file?.auth?.type || "azure-identity"
    : file?.auth?.type || process.env.FOUNDRY_AUTH_TYPE || "azure-identity";

  const apiKey = envFirst
    ? process.env.FOUNDRY_API_KEY || (file?.auth as { apiKey?: string } | undefined)?.apiKey
    : (file?.auth as { apiKey?: string } | undefined)?.apiKey || process.env.FOUNDRY_API_KEY;

  const auth: FoundryAuth =
    authType === "api-key" && apiKey ? { type: "api-key", apiKey } : { type: "azure-identity" };

  let source: FoundryConfigSource = "env";
  if (file?.resourceId && !envFirst) {
    source = resourceId === file.resourceId ? "file" : "file+env-fallback";
  } else if (file?.resourceId && envFirst && resourceId === process.env.FOUNDRY_RESOURCE_ID) {
    source = "env";
  } else if (file?.resourceId) {
    source = "file+env-fallback";
  }

  return {
    resourceId,
    projectId,
    auth,
    source,
    configPath: fromFile?.path,
    rateLimit: {
      maxRetries: intEnv("JOB_RATE_LIMIT_MAX_RETRIES", 30),
      baseDelayMs: intEnv("JOB_RATE_LIMIT_BASE_DELAY_MS", 8000),
      maxDelayMs: intEnv("JOB_RATE_LIMIT_MAX_DELAY_MS", 90000),
    },
  };
}
