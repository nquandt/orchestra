import {
  applyProvisionedPath,
  buildDiscoveredPipelineSpec,
  discoverPipelineFile,
  discoverRepo,
  formatDiscoverySummary,
  getContextDefinition,
  getProvidedCapabilities,
  provisionCapabilities,
  resolveContext,
  resolveSandboxToolsDir,
  tryLoadPipelineSpec,
} from "@orchestra/pipeline";
import { bootLog } from "./log.js";

function applyProvisionedEnv(toolsDir: string, env: NodeJS.ProcessEnv): void {
  const merged = applyProvisionedPath(toolsDir, { ...process.env, ...env });
  if (merged.PATH) process.env.PATH = merged.PATH;
  if (merged.DOTNET_ROOT) process.env.DOTNET_ROOT = merged.DOTNET_ROOT;
}

async function provisionFromSpec(
  repoDir: string,
  scratchDir: string,
  label: string,
  spec: Awaited<ReturnType<typeof tryLoadPipelineSpec>>,
  provided: Set<string>,
): Promise<void> {
  if (!spec || provided.size === 0) return;
  const toolsDir = resolveSandboxToolsDir({ ...process.env, ORCHESTRA_SCRATCH_DIR: scratchDir });
  const env = await provisionCapabilities({
    spec,
    provided,
    toolsDir,
    onLog: (message) => bootLog(`[provision] ${message}`),
  });
  applyProvisionedEnv(toolsDir, env);
  bootLog(`Toolchain: provisioned for ${label}`);
}

/**
 * Prepare sandbox toolchain before the agent's first turn.
 *
 * - **Pipeline contract present** → provision capabilities declared in
 *   `.orchestra/pipeline.yaml` (explicit, not discovery).
 * - **No pipeline contract** → discovery fallback (manifest walk + inferred spec).
 */
export async function bootstrapToolchain(repoDir: string, scratchDir: string): Promise<void> {
  const contractPath = discoverPipelineFile(repoDir);
  if (contractPath) {
    const spec = await tryLoadPipelineSpec(repoDir);
    if (!spec) {
      bootLog(`Toolchain: pipeline contract at ${contractPath} could not be loaded — skipping provision`);
      return;
    }
    const context = resolveContext("sandbox", process.env);
    const provided = getProvidedCapabilities(getContextDefinition(spec, context));
    bootLog(`Toolchain: using pipeline contract (${contractPath}), context=${context}`);
    await provisionFromSpec(repoDir, scratchDir, "pipeline contract", spec, provided);
    return;
  }

  const discovery = discoverRepo(repoDir);
  if (discovery.markers.length === 0) {
    bootLog("Toolchain discovery: no markers found — sandbox base image only (bun, git, docker)");
    return;
  }

  bootLog("Toolchain discovery (no .orchestra/pipeline.yaml):\n" + formatDiscoverySummary(discovery).split("\n").map((l) => `  ${l}`).join("\n"));

  const spec = buildDiscoveredPipelineSpec(discovery);
  await provisionFromSpec(repoDir, scratchDir, "discovered toolchain", spec, discovery.capabilities);
}
