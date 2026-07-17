/**
 * Pipeline validation gates — startup baseline + pre-push (deterministic, not agent-driven).
 */

import {
  resolveSandboxToolsDir,
  runPipeline,
  type PipelineEvent,
  type PipelineTrigger,
  type RunPipelineResult,
} from "@orchestra/pipeline";
import { isOrchestrationOnlyPrompt } from "@orchestra/harness";
import { existsSync } from "node:fs";
import type { WorkerContext } from "./context.js";
import { gitTry } from "./git-handoff.js";

export interface PrePushValidationResult {
  ran: boolean;
  blocked: boolean;
  success: boolean;
  message?: string;
  failedStep?: string;
  /** Tail of the failing step's captured output (for fix-prompt injection). */
  failureOutput?: string;
}

const FAILURE_OUTPUT_MAX_LINES = 120;

export function tailLines(text: string, maxLines: number = FAILURE_OUTPUT_MAX_LINES): string {
  const lines = text.split("\n");
  return lines.length <= maxLines
    ? text
    : `… (${lines.length - maxLines} earlier lines omitted)\n${lines.slice(-maxLines).join("\n")}`;
}

function parsePorcelainPaths(porcelain: string): string[] {
  return porcelain
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const rest = line.slice(3).trim();
      const arrow = rest.indexOf(" -> ");
      return arrow >= 0 ? rest.slice(arrow + 4) : rest;
    });
}

function areEphemeralRepoChanges(paths: string[]): boolean {
  if (paths.length === 0) return false;
  return paths.every((p) => /^scripts\/[^/]+\.(sh|bash|py|js|mjs)$/i.test(p));
}

export function collectChangedPaths(ctx: WorkerContext): string[] {
  if (!existsSync(`${ctx.cfg.repoDir}/.git`)) return [];

  const paths = new Set<string>();
  const porcelain = gitTry(ctx, ["status", "--porcelain"]);
  if (porcelain) {
    for (const path of parsePorcelainPaths(porcelain)) paths.add(path);
  }

  const trunk = ctx.cfg.trunkBranch;
  const trunkRef = gitTry(ctx, ["rev-parse", "--verify", `origin/${trunk}`]);
  if (trunkRef) {
    const diffNames = gitTry(ctx, ["diff", "--name-only", `${trunkRef}..HEAD`]);
    if (diffNames) {
      for (const path of diffNames.split("\n").filter(Boolean)) paths.add(path);
    }
  }

  return [...paths];
}

function hasPushableChanges(ctx: WorkerContext): boolean {
  if (!existsSync(`${ctx.cfg.repoDir}/.git`)) return false;
  const porcelain = gitTry(ctx, ["status", "--porcelain"]);
  if (porcelain) return true;

  const localHead = gitTry(ctx, ["rev-parse", "HEAD"]);
  const remoteRef = gitTry(ctx, ["rev-parse", "--verify", `origin/${ctx.cfg.workBranch}`]);
  if (!localHead) return false;
  if (!remoteRef) {
    const trunkRef = gitTry(ctx, ["rev-parse", "--verify", `origin/${ctx.cfg.trunkBranch}`]);
    if (!trunkRef) return true;
    return (gitTry(ctx, ["rev-list", "--count", `${trunkRef}..HEAD`]) ?? "0") !== "0";
  }
  return localHead !== remoteRef;
}

async function emitPipelineEvent(ctx: WorkerContext, event: PipelineEvent): Promise<void> {
  await ctx.emit(event.type, {
    type: event.type,
    jobId: ctx.cfg.jobId,
    workflow: event.workflow,
    context: event.context,
    trigger: event.trigger,
    executor: event.executor,
    stepId: event.stepId,
    run: event.run,
    success: event.success,
    exitCode: event.exitCode,
    durationMs: event.durationMs,
    skippedReason: event.skippedReason,
    reason: event.reason,
    failedStep: event.failedStep,
    stream: event.stream,
    output: event.output,
  });
}

async function runValidationPipeline(
  ctx: WorkerContext,
  options: {
    workflow: string;
    trigger: PipelineTrigger;
    changedPaths?: string[];
  },
): Promise<{ result: RunPipelineResult; stepOutputs: Map<string, string[]> }> {
  const stepOutputs = new Map<string, string[]>();
  const result = await runPipeline({
    workflow: options.workflow,
    context: "sandbox",
    repoDir: ctx.cfg.repoDir,
    trigger: options.trigger,
    changedPaths: options.changedPaths,
    toolsDir: resolveSandboxToolsDir(process.env),
    onEvent: (event) => {
      if (event.type === "pipeline.step.output" && event.stepId && event.output) {
        const lines = stepOutputs.get(event.stepId) ?? [];
        lines.push(event.output);
        stepOutputs.set(event.stepId, lines);
      }
      void emitPipelineEvent(ctx, event);
    },
  });
  return { result, stepOutputs };
}

function buildFailureResult(
  result: RunPipelineResult,
  stepOutputs: Map<string, string[]>,
  label: string,
  blockOnFailure: "always" | "pre-push-mode",
): PrePushValidationResult {
  const message = result.message ?? `${label} failed (exit ${result.exitCode})`;
  const failedStep = result.failedStep;
  const failureOutput = failedStep
    ? tailLines((stepOutputs.get(failedStep) ?? []).join("\n"))
    : undefined;

  if (blockOnFailure === "always") {
    return { ran: true, blocked: true, success: false, message, failedStep, failureOutput };
  }

  const mode = result.mode ?? "strict";
  if (mode === "warn") {
    return { ran: true, blocked: false, success: false, message, failedStep, failureOutput };
  }

  return { ran: true, blocked: true, success: false, message, failedStep, failureOutput };
}

/**
 * Run baseline validation before the agent's first turn (sandbox context).
 * Fails the job when the repo's validate workflow does not pass on a clean checkout.
 */
export async function runStartupValidation(ctx: WorkerContext): Promise<PrePushValidationResult> {
  if (process.env.ORCHESTRA_SKIP_VALIDATION === "1") {
    const message = "Startup validation skipped (ORCHESTRA_SKIP_VALIDATION=1)";
    ctx.log(message);
    await ctx.emit("pipeline.skipped", {
      type: "pipeline.skipped",
      jobId: ctx.cfg.jobId,
      reason: "ORCHESTRA_SKIP_VALIDATION=1",
    });
    return { ran: false, blocked: false, success: true, message };
  }

  if (!existsSync(`${ctx.cfg.repoDir}/.git`)) {
    const message = "Startup validation skipped (no git repository)";
    ctx.log(message);
    return { ran: false, blocked: false, success: true, message };
  }

  const workflow = process.env.ORCHESTRA_PIPELINE_WORKFLOW ?? "validate";
  ctx.log(`Running startup validation (${workflow})...`);

  const { result, stepOutputs } = await runValidationPipeline(ctx, {
    workflow,
    trigger: "manual",
  });

  if (result.skipped) {
    ctx.log(result.message ?? "Startup validation skipped");
    return { ran: false, blocked: false, success: true, message: result.message };
  }

  if (result.success) {
    const message = result.message ?? "Startup validation passed";
    ctx.log(message);
    const passed = { ran: true, blocked: false, success: true, message };
    ctx.lastValidation = passed;
    return passed;
  }

  const failure = buildFailureResult(result, stepOutputs, "Startup validation", "always");
  ctx.logError(`${failure.message} — job cannot start until the baseline passes`);
  ctx.lastValidation = failure;
  return failure;
}

/**
 * Run pre-push validation from `.orchestra/pipeline.yaml` (sandbox context).
 * Returns whether push should be blocked (strict mode failure).
 */
export async function runPrePushValidation(ctx: WorkerContext): Promise<PrePushValidationResult> {
  if (process.env.ORCHESTRA_SKIP_VALIDATION === "1") {
    const message = "Pre-push validation skipped (ORCHESTRA_SKIP_VALIDATION=1)";
    ctx.log(message);
    await ctx.emit("pipeline.skipped", {
      type: "pipeline.skipped",
      jobId: ctx.cfg.jobId,
      reason: "ORCHESTRA_SKIP_VALIDATION=1",
    });
    return { ran: false, blocked: false, success: true, message };
  }

  if (!hasPushableChanges(ctx)) {
    const message = "Pre-push validation skipped (no pushable changes)";
    ctx.log(message);
    await ctx.emit("pipeline.skipped", {
      type: "pipeline.skipped",
      jobId: ctx.cfg.jobId,
      reason: "no pushable changes",
    });
    return { ran: false, blocked: false, success: true, message };
  }

  const changedPaths = collectChangedPaths(ctx);
  if (isOrchestrationOnlyPrompt(ctx.cfg.prompt) && areEphemeralRepoChanges(changedPaths)) {
    const message = "Pre-push validation skipped (orchestration-only ephemeral script changes)";
    ctx.log(message);
    await ctx.emit("pipeline.skipped", {
      type: "pipeline.skipped",
      jobId: ctx.cfg.jobId,
      reason: "orchestration-only ephemeral changes",
    });
    return { ran: false, blocked: false, success: true, message };
  }

  const workflow = process.env.ORCHESTRA_PIPELINE_WORKFLOW ?? "validate";
  ctx.log(`Running pre-push validation (${workflow})...`);

  const { result, stepOutputs } = await runValidationPipeline(ctx, {
    workflow,
    trigger: "pre-push",
    changedPaths,
  });

  if (result.skipped) {
    ctx.log(result.message ?? "Pre-push validation skipped");
    return { ran: false, blocked: false, success: true, message: result.message };
  }

  if (result.success) {
    ctx.log(result.message ?? "Pre-push validation passed");
    return { ran: true, blocked: false, success: true, message: result.message };
  }

  const failure = buildFailureResult(result, stepOutputs, "Pre-push validation", "pre-push-mode");
  if (failure.blocked) {
    ctx.logError(`${failure.message} — strict mode, push blocked`);
  } else {
    ctx.logError(`${failure.message} — warn mode, push allowed`);
  }
  return failure;
}
