"use strict";

/** Default Foundry deployment when --model is omitted (keep in sync with Orchestra.Shared/OrchestraDefaults.cs). */
const DEFAULT_MODEL = "DeepSeek-V4-Flash";

/**
 * Resolve configuration from environment variables and CLI flags.
 *
 * Environment variables (injected by Orchestrator into sandboxes):
 *   ORCA_API_URL    — Orchestra API base URL
 *   ORCA_TOKEN      — Auth token for API calls
 *   ORCA_JOB_ID     — Current job ID
 *   ORCA_TASK_ID    — Current task ID (if task-driven)
 *   ORCA_PROJECT_ID — Current project ID
 *   ORCA_ROLE       — Agent role (engineer, architect, etc.)
 */

function getConfig(opts = {}) {
  return {
    apiUrl: (opts.apiUrl || process.env.ORCA_API_URL || "").replace(/\/+$/, ""),
    token: opts.token || process.env.ORCA_TOKEN || "",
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
function validateConfig(cfg, required = ["apiUrl"]) {
  for (const key of required) {
    if (!cfg[key]) {
      return `Missing required config: ${key}. Set ORCA_${key.replace(/([A-Z])/g, "_$1").toUpperCase()} or pass --${key.replace(/([A-Z])/g, "-$1").toLowerCase()}.`;
    }
  }
  return null;
}

module.exports = { getConfig, validateConfig, DEFAULT_MODEL };
