/** Execution context — sandbox (agent), ci (GHA / Orchestra Pipelines), or auto. */
export type PipelineContext = "sandbox" | "ci" | "auto";

export interface RunPipelineOptions {
  /** Workflow name from .orchestra/pipeline.yaml (default: validate). */
  workflow?: string;
  context?: PipelineContext;
  /** Repo root containing .orchestra/pipeline.yaml */
  repoDir?: string;
  dryRun?: boolean;
}

export interface RunPipelineResult {
  success: boolean;
  exitCode: number;
  workflow: string;
  context: PipelineContext;
  message?: string;
}
