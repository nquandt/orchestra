import { missingCapabilities } from "./capabilities.ts";
import {
  buildContextEnv,
  getContextDefinition,
  getProvidedCapabilities,
  resolveContext,
} from "./context.ts";
import { orderSteps, stepCapabilityNeeds, stepDependencyIds } from "./dag.ts";
import { emitPipelineEvent } from "./events.ts";
import { PipelineError } from "./errors.ts";
import { executeStep, skippedStep, type StepExecutionResult } from "./executor.ts";
import { discoverValidateScript, tryLoadPipelineSpec } from "./load.ts";
import { provisionCapabilities } from "./provision.ts";
import { resolveWorkflowForTrigger } from "./resolve.ts";
import { normalizeWorkflowSteps, type ResolvedStep } from "./schema.ts";
import type { PipelineContext, PrePushMode, RunPipelineOptions, RunPipelineResult } from "./types.ts";

const DEFAULT_WORKFLOW = "validate";
const DEFAULT_REPO_DIR = process.cwd();

export interface DryRunStepPlan {
  stepId: string;
  run: string;
  action: "run" | "skip";
  reason?: string;
}

export interface DryRunPlan {
  workflow: string;
  context: Exclude<PipelineContext, "auto">;
  repoDir: string;
  steps: DryRunStepPlan[];
}

function formatStepHeader(step: ResolvedStep): string {
  return `${step.id}: ${step.run}`;
}

function logStep(message: string): void {
  console.error(message);
}

function planSteps(
  steps: ResolvedStep[],
  provided: Set<string>,
  completed: Set<string>,
  failed: Set<string>,
): DryRunStepPlan[] {
  const stepIds = new Set(steps.map((step) => step.id));
  const plans: DryRunStepPlan[] = [];

  for (const step of steps) {
    const unmetDeps = stepDependencyIds(step, stepIds).filter((id) => !completed.has(id));
    if (unmetDeps.length > 0) {
      plans.push({
        stepId: step.id,
        run: step.run,
        action: "skip",
        reason: `waiting on failed or skipped steps: ${unmetDeps.join(", ")}`,
      });
      continue;
    }

    const blockedByFailure = stepDependencyIds(step, stepIds).some((id) => failed.has(id));
    if (blockedByFailure) {
      plans.push({
        stepId: step.id,
        run: step.run,
        action: "skip",
        reason: "dependency failed",
      });
      failed.add(step.id);
      continue;
    }

    const capabilityNeeds = stepCapabilityNeeds(step, stepIds);
    const missing = missingCapabilities(capabilityNeeds, provided);
    if (missing.length > 0) {
      plans.push({
        stepId: step.id,
        run: step.run,
        action: "skip",
        reason: `missing capabilities: ${missing.join(", ")}`,
      });
      completed.add(step.id);
      continue;
    }

    plans.push({ stepId: step.id, run: step.run, action: "run" });
    completed.add(step.id);
  }

  return plans;
}

export function buildDryRunPlan(
  steps: ResolvedStep[],
  provided: Set<string>,
): DryRunPlan["steps"] {
  return planSteps(steps, provided, new Set(), new Set());
}

function formatDryRunMessage(plan: DryRunPlan): string {
  const lines = [
    `dry-run: workflow "${plan.workflow}" in context "${plan.context}" at ${plan.repoDir}`,
  ];
  for (const step of plan.steps) {
    if (step.action === "run") {
      lines.push(`  [run] ${step.stepId}: ${step.run}`);
    } else {
      lines.push(`  [skip] ${step.stepId}: ${step.reason ?? "skipped"}`);
    }
  }
  return lines.join("\n");
}

async function runValidateScript(repoDir: string, context: Exclude<PipelineContext, "auto">): Promise<RunPipelineResult> {
  const script = discoverValidateScript(repoDir);
  if (!script) {
    throw new PipelineError(`No pipeline contract found under ${repoDir}`, 3);
  }

  const proc = Bun.spawn(["bash", script], {
    cwd: repoDir,
    env: {
      ...process.env,
      ORCHESTRA_PIPELINE_CONTEXT: context,
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await proc.exited;
  return {
    success: exitCode === 0,
    exitCode,
    workflow: DEFAULT_WORKFLOW,
    context,
    message:
      exitCode === 0
        ? `scripts/validate.sh completed successfully (${context})`
        : `scripts/validate.sh failed with exit code ${exitCode}`,
  };
}

async function runWorkflowSteps(
  steps: ResolvedStep[],
  provided: Set<string>,
  repoDir: string,
  env: NodeJS.ProcessEnv,
  workflowName: string,
  context: Exclude<PipelineContext, "auto">,
  trigger: RunPipelineOptions["trigger"],
  onEvent: RunPipelineOptions["onEvent"],
): Promise<{ success: boolean; failedStep?: string; results: StepExecutionResult[] }> {
  const ordered = orderSteps(steps);
  const stepIds = new Set(ordered.map((step) => step.id));
  const completed = new Set<string>();
  const failed = new Set<string>();
  const results: StepExecutionResult[] = [];

  for (const step of ordered) {
    const unmetDeps = stepDependencyIds(step, stepIds).filter((id) => !completed.has(id));
    if (unmetDeps.length > 0) {
      const result = skippedStep(step.id, `waiting on steps: ${unmetDeps.join(", ")}`);
      results.push(result);
      logStep(`[skip] ${formatStepHeader(step)} — ${result.skippedReason}`);
      emitPipelineEvent(onEvent, {
        type: "pipeline.step.end",
        workflow: workflowName,
        context,
        trigger,
        stepId: step.id,
        success: false,
        exitCode: 0,
        durationMs: 0,
        skippedReason: result.skippedReason,
      });
      failed.add(step.id);
      return { success: false, failedStep: step.id, results };
    }

    if (stepDependencyIds(step, stepIds).some((id) => failed.has(id))) {
      const result = skippedStep(step.id, "dependency failed");
      results.push(result);
      logStep(`[skip] ${formatStepHeader(step)} — ${result.skippedReason}`);
      emitPipelineEvent(onEvent, {
        type: "pipeline.step.end",
        workflow: workflowName,
        context,
        trigger,
        stepId: step.id,
        success: false,
        exitCode: 0,
        durationMs: 0,
        skippedReason: result.skippedReason,
      });
      failed.add(step.id);
      return { success: false, failedStep: step.id, results };
    }

    const capabilityNeeds = stepCapabilityNeeds(step, stepIds);
    // Check against the step env's PATH so provisioned tools (dotnet in toolsDir) count.
    const missing = missingCapabilities(capabilityNeeds, provided, env.PATH);
    if (missing.length > 0) {
      const result = skippedStep(step.id, `missing capabilities: ${missing.join(", ")}`);
      results.push(result);
      logStep(`[skip] ${formatStepHeader(step)} — ${result.skippedReason}`);
      emitPipelineEvent(onEvent, {
        type: "pipeline.step.end",
        workflow: workflowName,
        context,
        trigger,
        stepId: step.id,
        success: true,
        exitCode: 0,
        durationMs: 0,
        skippedReason: result.skippedReason,
      });
      completed.add(step.id);
      continue;
    }

    logStep(`[run] ${formatStepHeader(step)}`);
    emitPipelineEvent(onEvent, {
      type: "pipeline.step.start",
      workflow: workflowName,
      context,
      trigger,
      stepId: step.id,
      run: step.run,
    });

    const started = Date.now();
    const result = await executeStep(step, {
      repoDir,
      env,
      onOutput: (chunk, stream) => {
        emitPipelineEvent(onEvent, {
          type: "pipeline.step.output",
          workflow: workflowName,
          context,
          trigger,
          stepId: step.id,
          stream,
          output: chunk,
        });
      },
    });
    results.push(result);
    const duration = Date.now() - started;

    emitPipelineEvent(onEvent, {
      type: "pipeline.step.end",
      workflow: workflowName,
      context,
      trigger,
      stepId: step.id,
      success: result.success,
      exitCode: result.exitCode,
      durationMs: duration,
      skippedReason: result.skippedReason,
    });

    if (result.success) {
      logStep(`[ok] ${step.id} (${duration}ms)`);
      completed.add(step.id);
      continue;
    }

    logStep(`[fail] ${step.id} exited ${result.exitCode} (${duration}ms)`);
    failed.add(step.id);
    return { success: false, failedStep: step.id, results };
  }

  return { success: true, results };
}

function skippedResult(
  workflowName: string,
  context: Exclude<PipelineContext, "auto">,
  reason: string,
  mode?: PrePushMode,
): RunPipelineResult {
  return {
    success: true,
    exitCode: 0,
    workflow: workflowName,
    context,
    skipped: true,
    mode,
    message: reason,
  };
}

/**
 * Execute a workflow from `.orchestra/pipeline.yaml`.
 */
export async function runPipeline(options: RunPipelineOptions = {}): Promise<RunPipelineResult> {
  const requestedWorkflow = options.workflow ?? DEFAULT_WORKFLOW;
  const repoDir = options.repoDir ?? DEFAULT_REPO_DIR;
  const context = resolveContext(options.context, process.env);
  const started = Date.now();

  try {
    const spec = await tryLoadPipelineSpec(repoDir);
    if (!spec) {
      if (options.dryRun) {
        return skippedResult(requestedWorkflow, context, "dry-run: no pipeline contract found");
      }
      return await runValidateScript(repoDir, context);
    }

    const resolution = resolveWorkflowForTrigger(
      spec,
      requestedWorkflow,
      options.trigger,
      options.changedPaths,
    );

    if (resolution.skipped) {
      const reason = resolution.reason ?? "workflow skipped";
      emitPipelineEvent(options.onEvent, {
        type: "pipeline.skipped",
        workflow: resolution.workflowName,
        context,
        trigger: options.trigger,
        reason,
      });
      if (options.dryRun) {
        return {
          ...skippedResult(resolution.workflowName, context, `dry-run: skipped (${reason})`, resolution.mode),
          message: `dry-run: workflow "${resolution.workflowName}" skipped (${reason})`,
        };
      }
      return skippedResult(resolution.workflowName, context, reason, resolution.mode);
    }

    const workflowName = resolution.workflowName;
    const workflow = resolution.workflow;
    const contextDef = getContextDefinition(spec, context);
    const provided = getProvidedCapabilities(contextDef);
    const steps = normalizeWorkflowSteps(workflow.steps);

    if (options.dryRun) {
      const plan: DryRunPlan = {
        workflow: workflowName,
        context,
        repoDir,
        steps: buildDryRunPlan(steps, provided),
      };
      return {
        success: true,
        exitCode: 0,
        workflow: workflowName,
        context,
        mode: resolution.mode,
        message: formatDryRunMessage(plan),
      };
    }

    emitPipelineEvent(options.onEvent, {
      type: "pipeline.run.start",
      workflow: workflowName,
      context,
      trigger: options.trigger,
      executor: options.toolsDir ? "sandbox" : "local",
    });

    let env = buildContextEnv(process.env, contextDef);
    if (options.toolsDir) {
      env = await provisionCapabilities({
        spec,
        provided,
        toolsDir: options.toolsDir,
        onLog: (message) => logStep(`[provision] ${message}`),
      });
      env = {
        ...env,
        ...(contextDef.env ?? {}),
      };
    }

    logStep(`[pipeline] workflow=${workflowName} context=${context} repo=${repoDir}`);

    const outcome = await runWorkflowSteps(
      steps,
      provided,
      repoDir,
      env,
      workflowName,
      context,
      options.trigger,
      options.onEvent,
    );

    const durationMs = Date.now() - started;
    if (!outcome.success) {
      emitPipelineEvent(options.onEvent, {
        type: "pipeline.run.end",
        workflow: workflowName,
        context,
        trigger: options.trigger,
        success: false,
        durationMs,
        failedStep: outcome.failedStep,
      });
      return {
        success: false,
        exitCode: 1,
        workflow: workflowName,
        context,
        mode: resolution.mode,
        failedStep: outcome.failedStep,
        message: `Workflow "${workflowName}" failed at step "${outcome.failedStep}"`,
      };
    }

    emitPipelineEvent(options.onEvent, {
      type: "pipeline.run.end",
      workflow: workflowName,
      context,
      trigger: options.trigger,
      success: true,
      durationMs,
    });

    return {
      success: true,
      exitCode: 0,
      workflow: workflowName,
      context,
      mode: resolution.mode,
      message: `Workflow "${workflowName}" completed successfully (${context})`,
    };
  } catch (err) {
    if (err instanceof PipelineError) {
      if (err.exitCode === 3 && discoverValidateScript(repoDir)) {
        return await runValidateScript(repoDir, context);
      }
      return {
        success: false,
        exitCode: err.exitCode,
        workflow: requestedWorkflow,
        context,
        message: err.message,
      };
    }
    throw err;
  }
}
