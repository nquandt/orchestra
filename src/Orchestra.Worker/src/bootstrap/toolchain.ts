import {
  applyProvisionedPath,
  discoverPipelineFile,
  discoverRepo,
  formatDiscoverySummary,
  provisionPipeline,
  resolveSandboxToolsDir,
} from "@orchestra/pipeline";
import { bootLog } from "./log.js";

function applyProvisionedEnv(toolsDir: string, env: NodeJS.ProcessEnv): void {
  const merged = applyProvisionedPath(toolsDir, { ...process.env, ...env });
  if (merged.PATH) process.env.PATH = merged.PATH;
  if (merged.DOTNET_ROOT) process.env.DOTNET_ROOT = merged.DOTNET_ROOT;
}

/**
 * Prepare sandbox toolchain before the agent's first turn.
 *
 * Provisions capabilities declared in `.orchestra/pipeline.yaml` (or inferred
 * from discovery when no contract exists). Validation runs separately and never
 * installs tools — see `runStartupValidation` / `runPrePushValidation`.
 */
export async function bootstrapToolchain(repoDir: string, scratchDir: string): Promise<void> {
  const contractPath = discoverPipelineFile(repoDir);
  if (contractPath) {
    bootLog(`Toolchain: using pipeline contract (${contractPath})`);
  } else {
    const discovery = discoverRepo(repoDir);
    if (discovery.markers.length === 0) {
      bootLog("Toolchain discovery: no markers found — sandbox base image only (bun, git, docker)");
      return;
    }
    bootLog(
      "Toolchain discovery (no .orchestra/pipeline.yaml):\n" +
        formatDiscoverySummary(discovery)
          .split("\n")
          .map((l) => `  ${l}`)
          .join("\n"),
    );
  }

  const toolsDir = resolveSandboxToolsDir({ ...process.env, ORCHESTRA_SCRATCH_DIR: scratchDir });
  const result = await provisionPipeline({
    repoDir,
    context: "sandbox",
    toolsDir,
    onLog: (message) => bootLog(`[provision] ${message}`),
  });

  if (result.skipped) {
    bootLog(`Toolchain: ${result.message ?? "nothing to provision"}`);
    return;
  }

  if (!result.success) {
    bootLog(`Toolchain provision failed: ${result.message ?? "unknown error"}`);
    return;
  }

  applyProvisionedEnv(toolsDir, result.env);
  bootLog(result.message ?? "Toolchain provisioned");
}
