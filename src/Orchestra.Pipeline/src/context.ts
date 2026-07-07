import type { ContextDef, PipelineSpec } from "./schema.ts";
import type { PipelineContext } from "./types.ts";

export function resolveContext(
  requested: PipelineContext | undefined,
  env: NodeJS.ProcessEnv,
): Exclude<PipelineContext, "auto"> {
  if (requested && requested !== "auto") return requested;

  const fromEnv = env.ORCHESTRA_PIPELINE_CONTEXT?.trim();
  if (fromEnv === "sandbox" || fromEnv === "ci") return fromEnv;

  if (env.CI === "true" || env.GITHUB_ACTIONS === "true") return "ci";
  if (env.ORCHESTRA_SKIP_DOCKER === "1") return "sandbox";

  return "sandbox";
}

export function getContextDefinition(
  spec: PipelineSpec,
  context: Exclude<PipelineContext, "auto">,
): ContextDef {
  return spec.contexts?.[context] ?? {};
}

export function getProvidedCapabilities(contextDef: ContextDef): Set<string> {
  return new Set(contextDef.provides ?? []);
}

export function buildContextEnv(
  env: NodeJS.ProcessEnv,
  contextDef: ContextDef,
): NodeJS.ProcessEnv {
  return {
    ...env,
    ...(contextDef.env ?? {}),
  };
}
