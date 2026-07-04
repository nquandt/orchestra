import type { PipelineContext, RunPipelineOptions, RunPipelineResult } from "./types.ts";

const DEFAULT_WORKFLOW = "validate";
const DEFAULT_REPO_DIR = process.cwd();

function resolveContext(requested: PipelineContext | undefined, env: NodeJS.ProcessEnv): PipelineContext {
  if (requested && requested !== "auto") return requested;
  const fromEnv = env.ORCHESTRA_PIPELINE_CONTEXT?.trim();
  if (fromEnv === "sandbox" || fromEnv === "ci") return fromEnv;
  // Worker sandboxes set ORCHESTRA_SKIP_DOCKER; treat as sandbox when unset in CI.
  if (env.CI === "true" || env.GITHUB_ACTIONS === "true") return "ci";
  if (env.ORCHESTRA_SKIP_DOCKER === "1") return "sandbox";
  return "sandbox";
}

/**
 * Execute a workflow from `.orchestra/pipeline.yaml`.
 * Stub until Phase 1 — returns a clear error instead of silently no-oping.
 */
export async function runPipeline(options: RunPipelineOptions = {}): Promise<RunPipelineResult> {
  const workflow = options.workflow ?? DEFAULT_WORKFLOW;
  const context = resolveContext(options.context, process.env);
  const repoDir = options.repoDir ?? DEFAULT_REPO_DIR;

  if (options.dryRun) {
    return {
      success: true,
      exitCode: 0,
      workflow,
      context,
      message: `dry-run: would run workflow "${workflow}" in context "${context}" at ${repoDir}`,
    };
  }

  return {
    success: false,
    exitCode: 2,
    workflow,
    context,
    message:
      "@orchestra/pipeline runner is not implemented yet — scaffold only. " +
      "See spec/spikes/s07-agent-pre-push-validation.md (Phase 1).",
  };
}
