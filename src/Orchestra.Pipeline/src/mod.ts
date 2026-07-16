/**
 * @orchestra/pipeline — portable runner for `.orchestra/pipeline.yaml`.
 * @module
 */

export { buildDryRunPlan, runPipeline, NO_PIPELINE_CONTRACT_MESSAGE, NO_PIPELINE_CONTRACT_REASON } from "./runner.ts";
export { loadPipelineSpec, tryLoadPipelineSpec, discoverPipelineFile, discoverValidateScript } from "./load.ts";
export type { PipelineContext, PipelineTrigger, PrePushMode, RunPipelineOptions, RunPipelineResult } from "./types.ts";
export type { PipelineSpec, WorkflowDef, StepDef, ResolvedStep } from "./schema.ts";
export type { DryRunPlan, DryRunStepPlan } from "./runner.ts";
export type { PipelineEvent, PipelineEventHandler, PipelineEventType } from "./events.ts";
export { pathMatches, resolveWorkflowForPaths } from "./paths.ts";
