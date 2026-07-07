/** Execution context — sandbox (agent), ci (GHA / Orchestra Pipelines), or auto. */
export type PipelineContext = "sandbox" | "ci" | "auto";

export type PipelineTrigger = "pre-push" | "pull_request" | "manual";

export type PrePushMode = "strict" | "warn" | "skip";

export interface RunPipelineOptions {
  /** Workflow name from .orchestra/pipeline.yaml (default: validate). */
  workflow?: string;
  context?: PipelineContext;
  /** Repo root containing .orchestra/pipeline.yaml */
  repoDir?: string;
  dryRun?: boolean;
  /** Trigger source (e.g. worker pre-push gate). */
  trigger?: PipelineTrigger;
  /** Changed repo paths for pre-push path filters. */
  changedPaths?: string[];
  /** Lazy-install capabilities under this directory (sandbox worker). */
  toolsDir?: string;
  /** Pipeline lifecycle events (`pipeline.*`). */
  onEvent?: import("./events.ts").PipelineEventHandler;
}

export interface RunPipelineResult {
  success: boolean;
  exitCode: number;
  workflow: string;
  context: PipelineContext;
  message?: string;
  skipped?: boolean;
  mode?: PrePushMode;
  failedStep?: string;
}
