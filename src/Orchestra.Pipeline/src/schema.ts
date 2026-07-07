import type { PipelineContext } from "./types.ts";

export interface PipelineSpec {
  version: number;
  capabilities?: Record<string, CapabilityDef>;
  contexts?: Record<string, ContextDef>;
  workflows: Record<string, WorkflowDef>;
}

export interface CapabilityDef {
  version?: string;
}

export interface ContextDef {
  provides?: string[];
  env?: Record<string, string>;
}

export interface WorkflowDef {
  description?: string;
  context?: PipelineContext | "auto";
  triggers?: Record<string, unknown>;
  steps: StepDef[];
}

export interface StepDef {
  id?: string;
  run: string;
  needs?: string[];
  "working-directory"?: string;
  env?: Record<string, string>;
  timeout?: number;
}

export interface ResolvedStep {
  id: string;
  run: string;
  needs: string[];
  workingDirectory?: string;
  env: Record<string, string>;
  timeout?: number;
}

export function normalizeWorkflowSteps(steps: StepDef[]): ResolvedStep[] {
  return steps.map((step, index) => ({
    id: step.id ?? `step-${index}`,
    run: step.run,
    needs: step.needs ?? [],
    workingDirectory: step["working-directory"],
    env: step.env ?? {},
    timeout: step.timeout,
  }));
}

export function assertPipelineSpec(value: unknown): PipelineSpec {
  if (!value || typeof value !== "object") {
    throw new Error("pipeline contract must be a YAML object");
  }

  const spec = value as Partial<PipelineSpec>;
  if (typeof spec.version !== "number") {
    throw new Error('pipeline contract must include numeric "version"');
  }
  if (!spec.workflows || typeof spec.workflows !== "object") {
    throw new Error('pipeline contract must include "workflows"');
  }

  for (const [name, workflow] of Object.entries(spec.workflows)) {
    if (!workflow || typeof workflow !== "object") {
      throw new Error(`workflow "${name}" must be an object`);
    }
    if (!Array.isArray(workflow.steps)) {
      throw new Error(`workflow "${name}" must include a "steps" array`);
    }
    for (const [index, step] of workflow.steps.entries()) {
      if (!step || typeof step !== "object" || typeof step.run !== "string" || step.run.trim() === "") {
        throw new Error(`workflow "${name}" step ${index} must include a non-empty "run" command`);
      }
    }
  }

  return spec as PipelineSpec;
}
