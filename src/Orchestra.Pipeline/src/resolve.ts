import type { PipelineSpec, WorkflowDef } from "./schema.ts";
import { resolveWorkflowForPaths, type PathTriggerConfig } from "./paths.ts";
import type { PipelineTrigger, PrePushMode } from "./types.ts";

export interface TriggerResolution {
  workflowName: string;
  workflow: WorkflowDef;
  skipped: boolean;
  reason?: string;
  mode?: PrePushMode;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

export function getPrePushConfig(workflow: WorkflowDef): {
  mode: PrePushMode;
  paths?: PathTriggerConfig;
} {
  const trigger = asRecord(workflow.triggers?.["pre-push"]);
  const mode = (trigger?.mode as PrePushMode | undefined) ?? "strict";
  const paths = asRecord(trigger?.paths) as PathTriggerConfig | undefined;
  return { mode, paths };
}

export function resolveWorkflowForTrigger(
  spec: PipelineSpec,
  requestedWorkflow: string,
  trigger: PipelineTrigger | undefined,
  changedPaths: string[] | undefined,
): TriggerResolution {
  const baseWorkflow = spec.workflows[requestedWorkflow];
  if (!baseWorkflow) {
    throw new Error(`Workflow "${requestedWorkflow}" not found in pipeline contract`);
  }

  if (trigger !== "pre-push") {
    return {
      workflowName: requestedWorkflow,
      workflow: baseWorkflow,
      skipped: false,
    };
  }

  const { mode, paths } = getPrePushConfig(baseWorkflow);
  if (mode === "skip") {
    return {
      workflowName: requestedWorkflow,
      workflow: baseWorkflow,
      skipped: true,
      reason: "pre-push mode=skip",
      mode,
    };
  }

  const pathResolution = resolveWorkflowForPaths(requestedWorkflow, paths, changedPaths ?? []);
  if (pathResolution.skipped) {
    return {
      workflowName: requestedWorkflow,
      workflow: baseWorkflow,
      skipped: true,
      reason: pathResolution.reason,
      mode,
    };
  }

  const workflowName = pathResolution.workflow;
  const workflow = spec.workflows[workflowName] ?? baseWorkflow;
  const variantMode = workflowName === requestedWorkflow ? mode : getPrePushConfig(workflow).mode;

  return {
    workflowName,
    workflow,
    skipped: false,
    mode: variantMode,
  };
}
