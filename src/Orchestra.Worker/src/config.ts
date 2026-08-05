/**
 * Worker configuration: env-var parsing, timeouts, and sandbox paths.
 *
 * Construct once via loadConfig() at startup. Mirrors the constants previously
 * defined at the top of worker.mjs.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { serviceBusNamespaceFqdn } from "./sb-transport.js";
import { isAgentMode, type AgentMode } from "@orchestra/agent";

/** One repo of a multi-repo job (env ORCHESTRA_REPOS manifest entry). */
export interface WorkerRepo {
  name: string;
  dir: string;
  url: string;
  branch: string;
  description?: string;
}

export interface Config {
  jobId: string;
  prompt: string;
  promptFile: string | undefined;

  sbConn: string;
  sbEnabled: boolean;
  /** Push the work branch automatically at turn/session end. Opt-in; explicit pushes ignore it. */
  autoPush: boolean;

  repoDir: string;
  /** Agent working directory: the repo dir (≤1 repo) or the repos parent (multi). */
  workspaceDir: string;
  /** Multi-repo manifest (mutable — mid-session repo adds append here). Empty = legacy single-repo env. */
  repos: WorkerRepo[];
  scratchDir: string;
  scriptScratchDir: string;

  workBranch: string;
  trunkBranch: string;
  /** Interactive remote session (spec/openspecs/remote-sessions.md): work directly
   * on the user's feature branch, sync remote commits before each turn, no auto-PR. */
  remoteSession: boolean;

  workerTimeoutMs: number;
  promptTimeoutMs: number;
  jobIdleTimeoutMs: number;
  jobAutonomousIdleMs: number;
  jobWaitingHumanTimeoutMs: number;
  jobAutoContinueMax: number;
  /** Per-turn tool loop cap for @orchestra/agent (default 80; higher for continuation jobs). */
  maxSteps: number;
  /** Autonomous retries when a turn hits maxSteps (default 3). */
  stepLimitContinueMax: number;
  autonomousMode: boolean;
  validationMaxAttempts: number;
  rateLimitMaxRetries: number;
  rateLimitBaseDelayMs: number;
  rateLimitMaxDelayMs: number;

  requestedModel: string;
  /** Which agent runs. undefined = the built-in in-process harness (`orca`). */
  harness?: string;
  /** Starting agent mode. undefined = `agent`, which is today's behavior exactly. */
  agentMode?: AgentMode;
}

/** Parse the ORCHESTRA_REPOS manifest ([{name,dir?,url,branch,description}]). */
export function parseReposManifest(raw: string | undefined): WorkerRepo[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as Array<Partial<WorkerRepo>>;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((r) => r?.name && r?.url)
      .map((r) => ({
        name: String(r.name),
        dir: r.dir || `/sandbox/repos/${r.name}`,
        url: String(r.url),
        branch: String(r.branch || "main"),
        description: r.description ? String(r.description) : undefined,
      }));
  } catch {
    return [];
  }
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const parsed = parseInt(raw ?? String(fallback), 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

const DEFAULT_MAX_TOOL_STEPS = 80;
const CONTINUATION_MAX_TOOL_STEPS = 160;

/** Per-turn tool budget — continuation jobs get a higher cap. */
export function resolveMaxToolSteps(): number {
  const explicit = process.env.JOB_MAX_TOOL_STEPS;
  if (explicit?.trim()) return intEnv("JOB_MAX_TOOL_STEPS", DEFAULT_MAX_TOOL_STEPS);
  const createdBy = process.env.JOB_CREATED_BY?.trim() ?? "";
  if (createdBy.startsWith("continued-from:")) return CONTINUATION_MAX_TOOL_STEPS;
  return DEFAULT_MAX_TOOL_STEPS;
}

/**
 * Read and validate configuration from the environment. Throws on missing
 * required inputs (JOB_ID, prompt) so the caller can report a startup failure.
 */
export function loadConfig(): Config {
  const jobId = process.env.JOB_ID;
  if (!jobId) throw new Error("JOB_ID required");

  const remoteSessionKind = process.env.ORCHESTRA_SESSION_KIND === "remote";

  const promptFile = process.env.JOB_PROMPT_FILE;
  const prompt =
    promptFile && existsSync(promptFile)
      ? readFileSync(promptFile, "utf8")
      : process.env.JOB_PROMPT ?? "";
  // Remote sessions may start promptless: the harness skips the initial turn
  // and waits for the first follow-up from the TUI.
  if (!prompt && !remoteSessionKind) throw new Error("JOB_PROMPT or JOB_PROMPT_FILE required");

  // Opt-in, and deliberately default-off: a session that publishes a branch on every turn end
  // surprises anyone experimenting against a shared repository. Explicit pushes are unaffected.
  const autoPush = /^(1|true|yes)$/i.test((process.env.ORCHESTRA_AUTO_PUSH ?? "").trim());

  const sbConn = process.env.SERVICE_BUS_CONNECTION ?? "";
  // Either credential source is sufficient. Managed identity (SERVICE_BUS_NAMESPACE) is preferred
  // and needs no secret; a SAS connection string remains valid, and is the only option against the
  // local emulator. Getting this wrong is silent: the worker runs the whole turn and emits every
  // event to stdout, so the job never leaves Running.
  const sbEnabled = sbConn.includes("Endpoint=") || serviceBusNamespaceFqdn().length > 0;

  const repos = parseReposManifest(process.env.ORCHESTRA_REPOS);
  const repoDir = repos.length > 0
    ? repos[0].dir
    : process.env.ORCHESTRA_REPO_DIR ||
      (existsSync("/sandbox/repo/.git") ? "/sandbox/repo" : "/workspace");
  const workspaceDir = repos.length > 1 ? (process.env.ORCHESTRA_REPOS_ROOT || "/sandbox/repos") : repoDir;
  const scratchDir = process.env.ORCHESTRA_SCRATCH_DIR || "/sandbox/.orchestra";
  const scriptScratchDir = join(scratchDir, "scripts");
  mkdirSync(scriptScratchDir, { recursive: true });

  const remoteSession = remoteSessionKind;

  return {
    jobId,
    prompt,
    promptFile,
    sbConn,
    sbEnabled,
    autoPush,
    repoDir,
    workspaceDir,
    repos,
    scratchDir,
    scriptScratchDir,
    workBranch: process.env.ORCHESTRA_WORK_BRANCH || process.env.ORCHESTRA_BRANCH || `orchestra/${jobId}`,
    trunkBranch: process.env.REPO_BRANCH || "main",
    remoteSession,
    workerTimeoutMs: intEnv("WORKER_TIMEOUT_MS", 3_600_000),
    promptTimeoutMs: intEnv("PROMPT_TIMEOUT_MS", 2_700_000),
    jobIdleTimeoutMs: intEnv("JOB_IDLE_TIMEOUT_MS", 300000),
    jobAutonomousIdleMs: intEnv("JOB_AUTONOMOUS_IDLE_MS", 5000),
    jobWaitingHumanTimeoutMs: intEnv("JOB_WAITING_HUMAN_TIMEOUT_MS", 86400000),
    jobAutoContinueMax: intEnv("JOB_AUTO_CONTINUE_MAX", 3),
    maxSteps: resolveMaxToolSteps(),
    stepLimitContinueMax: intEnv("JOB_STEP_LIMIT_CONTINUE_MAX", 3),
    autonomousMode: !remoteSession && process.env.ORCHESTRA_AUTONOMOUS !== "false",
    // In-session fix attempts when pre-push validation blocks (0 disables injection)
    validationMaxAttempts: intEnv("ORCHESTRA_VALIDATION_MAX_ATTEMPTS", 3),
    // Provider rate limits (429s) are retried per HTTP request in FoundryClient
    // (not accumulated across a whole job turn or session).
    rateLimitMaxRetries: intEnv("JOB_RATE_LIMIT_MAX_RETRIES", 30),
    rateLimitBaseDelayMs: intEnv("JOB_RATE_LIMIT_BASE_DELAY_MS", 8000),
    rateLimitMaxDelayMs: intEnv("JOB_RATE_LIMIT_MAX_DELAY_MS", 90000),
    requestedModel: process.env.JOB_MODEL || "gpt-5.4-nano",
    // Empty and absent mean the same thing — the built-in harness — so an empty string
    // must not become a registry lookup for "".
    harness: process.env.ORCHESTRA_HARNESS?.trim() || undefined,
    // An unrecognized mode falls back to `agent` rather than failing the job. The API is
    // the closed-set gate and rejects an unknown mode with 400; by the time the value is
    // in the sandbox's environment, refusing to run is a worse answer than running the
    // way every job ran before modes existed.
    agentMode: resolveAgentMode(process.env.ORCHESTRA_AGENT_MODE),
  };
}

function resolveAgentMode(raw: string | undefined): AgentMode | undefined {
  const trimmed = raw?.trim().toLowerCase();
  if (!trimmed) return undefined;
  return isAgentMode(trimmed) ? trimmed : undefined;
}

/** Idle-wait duration based on whether the last turn needs a human. */
export function resolveIdleTimeoutMs(cfg: Config, needsHuman: boolean): number {
  if (needsHuman) return cfg.jobWaitingHumanTimeoutMs;
  if (cfg.autonomousMode) return cfg.jobAutonomousIdleMs;
  return cfg.jobIdleTimeoutMs;
}
