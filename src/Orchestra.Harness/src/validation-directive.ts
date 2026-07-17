import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  agentValidateCommand,
  agentValidateDryRunCommand,
  orcaCliSelf,
} from "./orca-cli-self.js";
import { discoverRepo, formatDiscoverySummary, hasDiscoveredWorkflow } from "@orchestra/pipeline";

export type ValidationProfile = "worker" | "local-tui";

const CONTRACT_NAMES = ["pipeline.yaml", "validate.yaml"] as const;

/** True when the repo has a committed Orchestra pipeline contract. */
export function hasPipelineContract(repoDir: string): boolean {
  for (const name of CONTRACT_NAMES) {
    if (existsSync(join(repoDir, ".orchestra", name))) return true;
  }
  return false;
}

/** @deprecated Use `agentValidateCommand()` — resolves `ORCA_CLI_SELF` at runtime. */
export const AGENT_VALIDATE_COMMAND = "orca pipeline validate --context sandbox";

function workerValidationDirective(): string {
  return `WORKSPACE VALIDATION (Orchestra-managed — do NOT run orca pipeline validate yourself):
- At job start Orchestra provisions missing capabilities via \`orca pipeline provision\`, then runs the repo's \`.orchestra/pipeline.yaml\` \`validate\` workflow on a clean checkout.
- After you finish repo edits, Orchestra runs validation again automatically before git push (strict mode blocks push on failure).
- If validation fails, Orchestra injects the failure report into your session — fix the underlying problem; do not disable or skip validation steps.`;
}

function discoveredWorkerValidationDirective(discoverySummary: string): string {
  return [
    "WORKSPACE VALIDATION (discovered toolchain — Orchestra-managed, do NOT run orca pipeline validate yourself):",
    discoverySummary,
    "- Orchestra provisions missing capabilities at bootstrap (\`orca pipeline provision\`) and runs discovered validation at job start and before push.",
    "- Prefer repo package.json scripts (e.g. npm run build) over assuming npm is always on PATH.",
    "- Fix validation failures only when Orchestra injects a failure report into your session.",
  ].join("\n");
}

function localTuiValidationDirective(validateCmd: string, dryRunCmd: string, invokeNote: string): string {
  return `WORKSPACE VALIDATION (run before finishing code turns with repo edits):
- Discover contract at \`.orchestra/pipeline.yaml\` in the working repo (workflow: \`validate\`)
- Run: \`${validateCmd}\` (${invokeNote})
- Dry-run: \`${dryRunCmd}\`
- \`./scripts/validate.sh\` is an optional CI wrapper only — prefer \`orca pipeline\`
- After substantive edits, run validation and fix failures before declaring work complete
- In the local TUI, the user may run \`/validate\` — you cannot invoke slash commands; use the orca command below.`;
}

function discoveredLocalTuiValidationDirective(
  discoverySummary: string,
  validateCmd: string,
  dryRunCmd: string,
  invokeNote: string,
): string {
  return [
    "WORKSPACE VALIDATION (no .orchestra/pipeline.yaml — discovered toolchain):",
    discoverySummary,
    `- Run: \`${validateCmd}\` (${invokeNote})`,
    `- Dry-run: \`${dryRunCmd}\``,
    "- Cloud sandboxes provision npm/dotnet/python at bootstrap; locally run \`orca pipeline provision --context sandbox\` if those tools are missing from PATH.",
    "- Prefer repo package.json scripts (e.g. npm run build) over assuming npm is always on PATH.",
    "- After substantive edits, run validation and fix failures before declaring work complete",
    "- In the local TUI, the user may run `/validate` — you cannot invoke slash commands; use the orca command below.",
  ].join("\n");
}

/**
 * Platform validation guidance — injected for every session, regardless of AGENTS.md.
 * Customer repos only need `.orchestra/pipeline.yaml`; no AGENTS.md required.
 */
export function validationDirective(profile: ValidationProfile, repoDir?: string): string {
  if (repoDir !== undefined && !hasPipelineContract(repoDir)) {
    const discovery = discoverRepo(repoDir);
    if (!hasDiscoveredWorkflow(discovery)) return "";
    const summary = formatDiscoverySummary(discovery);
    if (profile === "worker") return discoveredWorkerValidationDirective(summary);
    const validateCmd = agentValidateCommand();
    const dryRunCmd = agentValidateDryRunCommand();
    const self = orcaCliSelf();
    const invokeNote =
      self === "orca"
        ? "Uses `orca` on PATH (sandboxes, global install)."
        : `Uses \`${self}\` from the repo launcher (ORCA_CLI_SELF).`;
    return discoveredLocalTuiValidationDirective(summary, validateCmd, dryRunCmd, invokeNote);
  }

  if (profile === "worker") return workerValidationDirective();

  const validateCmd = agentValidateCommand();
  const dryRunCmd = agentValidateDryRunCommand();
  const self = orcaCliSelf();
  const invokeNote =
    self === "orca"
      ? "Uses `orca` on PATH (sandboxes, global install)."
      : `Uses \`${self}\` from the repo launcher (ORCA_CLI_SELF).`;
  return localTuiValidationDirective(validateCmd, dryRunCmd, invokeNote);
}
