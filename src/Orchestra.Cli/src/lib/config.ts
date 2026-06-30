/**
 * Resolve configuration from environment variables and CLI flags.
 *
 * Environment variables (injected by the orchestrator into sandboxes):
 *   ORCA_API_URL    — Orchestra API base URL
 *   ORCA_TOKEN      — Auth token for API calls
 *   ORCA_JOB_ID     — Current job ID
 *   ORCA_TASK_ID    — Current task ID (if task-driven)
 *   ORCA_PROJECT_ID — Current project ID
 *   ORCA_ROLE       — Agent role (engineer, architect, etc.)
 */

import type { Config } from "../types.ts";

/** Default Foundry deployment when --model is omitted (keep in sync with Orchestra.Shared/OrchestraDefaults.cs). */
export const DEFAULT_MODEL = "DeepSeek-V4-Flash";

/** Resolve config from a command's parsed flags (`--api-url`/`--token`) plus env. */
export function getConfig(flags: Record<string, unknown> = {}): Config {
  const apiUrl = (flags["api-url"] as string) || "";
  const token = (flags["token"] as string) || "";
  return {
    apiUrl: (apiUrl || process.env.ORCA_API_URL || "").replace(/\/+$/, ""),
    token: token || process.env.ORCA_TOKEN || "",
    jobId: process.env.ORCA_JOB_ID || "",
    taskId: process.env.ORCA_TASK_ID || "",
    projectId: process.env.ORCA_PROJECT_ID || "",
    role: process.env.ORCA_ROLE || "",
  };
}

/**
 * Validate that required config values are present.
 * Returns an error message string or null if valid.
 */
export function validateConfig(cfg: Config, required: Array<keyof Config> = ["apiUrl"]): string | null {
  for (const key of required) {
    if (!cfg[key]) {
      return `Missing required config: ${key}. Set ORCA_${String(key).replace(/([A-Z])/g, "_$1").toUpperCase()} or pass --${String(key).replace(/([A-Z])/g, "-$1").toLowerCase()}.`;
    }
  }
  return null;
}
