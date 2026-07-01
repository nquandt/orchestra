/**
 * Worker configuration: env-var parsing, timeouts, and sandbox paths.
 *
 * Construct once via loadConfig() at startup. Mirrors the constants previously
 * defined at the top of worker.mjs.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Config {
  jobId: string;
  prompt: string;
  promptFile: string | undefined;

  sbConn: string;
  sbEnabled: boolean;

  repoDir: string;
  scratchDir: string;
  scriptScratchDir: string;

  workBranch: string;
  trunkBranch: string;

  workerTimeoutMs: number;
  promptTimeoutMs: number;
  jobIdleTimeoutMs: number;
  jobAutonomousIdleMs: number;
  jobWaitingHumanTimeoutMs: number;
  jobAutoContinueMax: number;
  autonomousMode: boolean;
  rateLimitMaxRetries: number;
  rateLimitBaseDelayMs: number;
  rateLimitMaxDelayMs: number;

  requestedModel: string;
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const parsed = parseInt(raw ?? String(fallback), 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

/**
 * Read and validate configuration from the environment. Throws on missing
 * required inputs (JOB_ID, prompt) so the caller can report a startup failure.
 */
export function loadConfig(): Config {
  const jobId = process.env.JOB_ID;
  if (!jobId) throw new Error("JOB_ID required");

  const promptFile = process.env.JOB_PROMPT_FILE;
  const prompt =
    promptFile && existsSync(promptFile)
      ? readFileSync(promptFile, "utf8")
      : process.env.JOB_PROMPT ?? "";
  if (!prompt) throw new Error("JOB_PROMPT or JOB_PROMPT_FILE required");

  const sbConn = process.env.SERVICE_BUS_CONNECTION ?? "";
  const sbEnabled = sbConn.includes("Endpoint=");

  const repoDir =
    process.env.ORCHESTRA_REPO_DIR ||
    (existsSync("/sandbox/repo/.git") ? "/sandbox/repo" : "/workspace");
  const scratchDir = process.env.ORCHESTRA_SCRATCH_DIR || "/sandbox/.orchestra";
  const scriptScratchDir = join(scratchDir, "scripts");
  mkdirSync(scriptScratchDir, { recursive: true });

  return {
    jobId,
    prompt,
    promptFile,
    sbConn,
    sbEnabled,
    repoDir,
    scratchDir,
    scriptScratchDir,
    workBranch: process.env.ORCHESTRA_BRANCH || `orchestra/${jobId}`,
    trunkBranch: process.env.REPO_BRANCH || "main",
    workerTimeoutMs: intEnv("WORKER_TIMEOUT_MS", 600000),
    promptTimeoutMs: intEnv("PROMPT_TIMEOUT_MS", 480000),
    jobIdleTimeoutMs: intEnv("JOB_IDLE_TIMEOUT_MS", 300000),
    jobAutonomousIdleMs: intEnv("JOB_AUTONOMOUS_IDLE_MS", 5000),
    jobWaitingHumanTimeoutMs: intEnv("JOB_WAITING_HUMAN_TIMEOUT_MS", 86400000),
    jobAutoContinueMax: intEnv("JOB_AUTO_CONTINUE_MAX", 3),
    autonomousMode: process.env.ORCHESTRA_AUTONOMOUS !== "false",
    // Provider rate limits (429s) are transient — wait them out with exponential
    // backoff instead of burning auto-continue attempts or giving up instantly.
    rateLimitMaxRetries: intEnv("JOB_RATE_LIMIT_MAX_RETRIES", 5),
    rateLimitBaseDelayMs: intEnv("JOB_RATE_LIMIT_BASE_DELAY_MS", 8000),
    rateLimitMaxDelayMs: intEnv("JOB_RATE_LIMIT_MAX_DELAY_MS", 90000),
    requestedModel: process.env.JOB_MODEL || "gpt-4o",
  };
}

/** Idle-wait duration based on whether the last turn needs a human. */
export function resolveIdleTimeoutMs(cfg: Config, needsHuman: boolean): number {
  if (needsHuman) return cfg.jobWaitingHumanTimeoutMs;
  if (cfg.autonomousMode) return cfg.jobAutonomousIdleMs;
  return cfg.jobIdleTimeoutMs;
}
