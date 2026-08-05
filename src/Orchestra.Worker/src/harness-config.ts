import type { HarnessConfig } from "@orchestra/harness";
import type { Config } from "./config.js";

export function toHarnessConfig(cfg: Config): HarnessConfig {
  return {
    mode: cfg.autonomousMode ? "autonomous" : "interactive",
    cwd: cfg.workspaceDir,
    repos: cfg.repos.map((r) => ({ name: r.name, dir: r.dir, branch: r.branch, description: r.description })),
    scratchDir: cfg.scratchDir,
    scriptScratchDir: cfg.scriptScratchDir,
    initialPrompt: cfg.prompt,
    requestedModel: cfg.requestedModel,
    promptTimeoutMs: cfg.promptTimeoutMs,
    idleTimeoutMs: cfg.jobIdleTimeoutMs,
    waitingHumanTimeoutMs: cfg.jobWaitingHumanTimeoutMs,
    autonomousIdleMs: cfg.jobAutonomousIdleMs,
    autoContinueMax: cfg.jobAutoContinueMax,
    maxSteps: cfg.maxSteps,
    stepLimitContinueMax: cfg.stepLimitContinueMax,
    maxRuntimeMs: cfg.workerTimeoutMs,
    jobId: cfg.jobId,
    taskId: process.env.ORCA_TASK_ID,
    orcaAvailable: !!(process.env.ORCA_API_URL && process.env.ORCA_TOKEN),
    runtime: "worker",
    harness: cfg.harness,
    agentMode: cfg.agentMode,
    rateLimit: {
      maxRetries: cfg.rateLimitMaxRetries,
      baseDelayMs: cfg.rateLimitBaseDelayMs,
      maxDelayMs: cfg.rateLimitMaxDelayMs,
    },
  };
}
