import {
  applyProvisionedPath,
  capabilityCommand,
  commandExists,
  discoverPipelineFile,
  discoverRepo,
  formatDiscoverySummary,
  provisionPipeline,
  resolveSandboxToolsDir,
} from "@orchestra/pipeline";
import { bootErr, bootLog } from "./log.js";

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
 * installs tools — see `runPrePushValidation`.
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
    // bootErr, not bootLog: a failed provision used to read like ordinary progress, so a session
    // whose tools never installed looked identical to a healthy one. The agent then spends turns
    // rediscovering that `npm` does not exist.
    bootErr(
      `Toolchain provision FAILED: ${result.message ?? "unknown error"}. ` +
        `Tools were not installed — commands needing them will fail with "command not found".`,
    );
    return;
  }

  applyProvisionedEnv(toolsDir, result.env);
  bootLog(result.message ?? "Toolchain provisioned");

  // "Provisioned" only means the install scripts exited 0. Verify the binaries actually resolve on
  // the PATH the agent will inherit, because a partial install reports success and then fails at
  // the first command — which is the failure mode this whole step exists to prevent.
  verifyProvisionedCapabilities(result.capabilities ?? [], process.env.PATH);
}

/** Report any capability whose command does not resolve, so the gap is stated once and up front. */
function verifyProvisionedCapabilities(capabilities: string[], path?: string): void {
  const missing = capabilities.filter((name) => {
    const command = capabilityCommand(name);
    return command ? !commandExists(command, path) : false;
  });
  if (missing.length === 0) return;

  bootErr(
    `Toolchain incomplete after provisioning: ${missing.join(", ")} not on PATH. ` +
      `The repository needs ${missing.length === 1 ? "this tool" : "these tools"}; ` +
      `commands using ${missing.length === 1 ? "it" : "them"} will fail.`,
  );
}
