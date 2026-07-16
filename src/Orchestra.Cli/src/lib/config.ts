/**
 * Resolve configuration from environment variables and CLI flags.
 *
 * Environment variables (injected by the orchestrator into sandboxes):
 *   ORCA_API_URL    — Orchestra API base URL
 *   ORCA_TOKEN      — Auth token for API calls
 *   ORCA_JOB_ID     — Current job ID
 *   ORCA_TASK_ID    — Current task ID (if task-driven)
 *   ORCA_PROJECT_ID — Current project ID (overrides .orchestra/project.json)
 *   ORCA_ROLE       — Agent role (engineer, architect, etc.)
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Config } from "../types.ts";
import { readLocalProject } from "./local-project.ts";

/** Default Foundry deployment when --model is omitted (keep in sync with Orchestra.Shared/OrchestraDefaults.cs). */
export const DEFAULT_MODEL = "gpt-5.4-nano";

/** Local AppHost — the last-resort API URL for laptop dev loops. */
export const DEFAULT_LOCAL_API_URL = "http://localhost:5013";

const ORCA_DIR = join(homedir(), ".orca");
export const ORCA_CONFIG_PATH = join(ORCA_DIR, "config.json");

/**
 * API URL persisted by `orca login` (~/.orca/config.json), with the cached
 * AzureCliCredential entry as a fallback (it records the last URL used).
 */
export function readPersistedApiUrl(): string {
  for (const file of [ORCA_CONFIG_PATH, join(ORCA_DIR, "azure-cli-token.json")]) {
    try {
      const value = (JSON.parse(readFileSync(file, "utf8")) as { apiUrl?: unknown })?.apiUrl;
      if (typeof value === "string" && value) return value;
    } catch {
      /* missing or malformed — try the next source */
    }
  }
  return "";
}

/** Remember the API URL (called by `orca login`) so every command uses it by default. */
export function persistApiUrl(apiUrl: string): void {
  try {
    mkdirSync(ORCA_DIR, { recursive: true });
    let existing: Record<string, unknown> = {};
    try {
      existing = JSON.parse(readFileSync(ORCA_CONFIG_PATH, "utf8")) as Record<string, unknown>;
    } catch {}
    writeFileSync(ORCA_CONFIG_PATH, JSON.stringify({ ...existing, apiUrl: apiUrl.replace(/\/+$/, "") }, null, 2));
  } catch {
    /* persistence is best-effort */
  }
}

/**
 * Resolve config: flags → env → ~/.orca/config.json (orca login) → local AppHost.
 * The launchers must NOT export a default ORCA_API_URL, or the persisted URL
 * can never win.
 */
export function getConfig(flags: Record<string, unknown> = {}): Config {
  const apiUrl = (flags["api-url"] as string) || "";
  const token = (flags["token"] as string) || "";
  return {
    apiUrl: (apiUrl || process.env.ORCA_API_URL || readPersistedApiUrl() || DEFAULT_LOCAL_API_URL).replace(/\/+$/, ""),
    token: token || process.env.ORCA_TOKEN || "",
    jobId: process.env.ORCA_JOB_ID || "",
    taskId: process.env.ORCA_TASK_ID || "",
    projectId: process.env.ORCA_PROJECT_ID || readLocalProject()?.projectId || "",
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
