/**
 * @orchestra/pipeline — portable runner for `.orchestra/pipeline.yaml`.
 * @module
 */

export { buildDryRunPlan, runPipeline, NO_PIPELINE_CONTRACT_MESSAGE, NO_PIPELINE_CONTRACT_REASON } from "./runner.ts";
export {
  discoverRepo,
  formatDiscoverySummary,
  expandWorkspacePatterns,
  MAX_MANIFEST_DEPTH,
  MAX_WORKSPACE_MANIFEST_DEPTH,
  MAX_MONOREPO_DIR_DEPTH,
  MAX_PACKAGE_JSON_DEPTH,
  MAX_PROJECT_GLOB_DEPTH,
  SANDBOX_BASE_CAPABILITIES,
} from "./discover.ts";
export type { DiscoveredMarker, DiscoveredMarkerKind, PackageManager, RepoDiscovery } from "./discover.ts";
export {
  buildDiscoveredPipelineSpec,
  DISCOVERY_FALLBACK_MESSAGE,
  DISCOVERY_FALLBACK_REASON,
  hasDiscoveredWorkflow,
} from "./discovered-spec.ts";
export { loadPipelineSpec, tryLoadPipelineSpec, discoverPipelineFile, discoverValidateScript } from "./load.ts";
export { getContextDefinition, getProvidedCapabilities, resolveContext } from "./context.ts";
export { capabilityCommand, commandExists, isCapabilityAvailable, missingCapabilities } from "./capabilities.ts";
export {
  provisionCapabilities,
  provisionPipeline,
  applyProvisionedPath,
  resolveSandboxToolsDir,
} from "./provision.ts";
export type { ProvisionPipelineOptions, ProvisionPipelineResult } from "./provision.ts";
export type { PipelineContext, PipelineTrigger, PrePushMode, RunPipelineOptions, RunPipelineResult } from "./types.ts";
export type { PipelineSpec, WorkflowDef, StepDef, ResolvedStep } from "./schema.ts";
export type { DryRunPlan, DryRunStepPlan } from "./runner.ts";
export type { PipelineEvent, PipelineEventHandler, PipelineEventType } from "./events.ts";
export { pathMatches, resolveWorkflowForPaths } from "./paths.ts";
export { StepHeartbeat } from "./step-heartbeat.ts";
export type { HeartbeatConfig } from "./step-heartbeat.ts";
