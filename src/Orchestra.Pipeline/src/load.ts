import { existsSync } from "node:fs";
import { join } from "node:path";
import { PipelineError } from "./errors.ts";
import { assertPipelineSpec, type PipelineSpec } from "./schema.ts";

const CONTRACT_CANDIDATES = ["pipeline.yaml", "validate.yaml"] as const;

export function discoverPipelineFile(repoDir: string): string | null {
  for (const name of CONTRACT_CANDIDATES) {
    const path = join(repoDir, ".orchestra", name);
    if (existsSync(path)) return path;
  }
  return null;
}

export function discoverValidateScript(repoDir: string): string | null {
  const path = join(repoDir, "scripts", "validate.sh");
  return existsSync(path) ? path : null;
}

export async function loadPipelineSpec(repoDir: string): Promise<PipelineSpec> {
  const path = discoverPipelineFile(repoDir);
  if (!path) {
    throw new PipelineError(
      `No pipeline contract found under ${repoDir}/.orchestra (expected pipeline.yaml)`,
      3,
    );
  }

  const text = await Bun.file(path).text();
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(text);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new PipelineError(`Failed to parse ${path}: ${detail}`);
  }

  try {
    return assertPipelineSpec(parsed);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new PipelineError(`Invalid pipeline contract at ${path}: ${detail}`);
  }
}

export async function tryLoadPipelineSpec(repoDir: string): Promise<PipelineSpec | null> {
  try {
    return await loadPipelineSpec(repoDir);
  } catch (err) {
    if (err instanceof PipelineError && err.exitCode === 3) return null;
    throw err;
  }
}
