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
- At job start Orchestra provisions missing capabilities via \`orca pipeline provision\` (toolchain only — no validate gate before the agent runs).
- After you finish repo edits, Orchestra runs validation automatically before git push (strict mode blocks push on failure).
- If validation fails, Orchestra injects the failure report into your session — fix the underlying problem; do not disable or skip validation steps.`;
}

function discoveredWorkerValidationDirective(discoverySummary: string): string {
  return [
    "WORKSPACE VALIDATION (discovered toolchain — Orchestra-managed, do NOT run orca pipeline validate yourself):",
    discoverySummary,
    "- Orchestra provisions missing capabilities at bootstrap (\`orca pipeline provision\`) and runs validation before push (not as a job-start blocker).",
    "- Prefer repo package.json scripts (e.g. npm run build) over assuming npm is always on PATH.",
    "- Fix validation failures only when Orchestra injects a failure report into your session.",
  ].join("\n");
}

function localTuiValidationDirective(validateCmd: string, dryRunCmd: string, invokeNote: string): string {
  return `WORKSPACE VALIDATION (user-initiated only via /validate command):
- CONSTRAINT: Do NOT run \`orca pipeline validate\`, \`./orca pipeline validate\`, or any validation commands yourself.
- The user controls validation via the \`/validate\` command in the TUI. You cannot invoke slash commands.
- If the user asks you to validate or wants validation output: ask them to run \`/validate\` in the TUI.
- \`./scripts/validate.sh\` is an optional CI wrapper only — do not run it.
- Trust that the user will validate when ready. Your job is to make code changes, not manage validation.`;
}

function discoveredLocalTuiValidationDirective(
  discoverySummary: string,
  validateCmd: string,
  dryRunCmd: string,
  invokeNote: string,
): string {
  return [
    "WORKSPACE VALIDATION (no .orchestra/pipeline.yaml — discovered toolchain, user-initiated only):",
    discoverySummary,
    "- CONSTRAINT: Do NOT run validation commands yourself (orca pipeline validate or equivalent scripts).",
    "- The user controls validation via the /validate command in the TUI.",
    "- If the user asks you to validate: tell them to run /validate in the TUI.",
    "- Cloud sandboxes provision npm/dotnet/python at bootstrap; locally run orca pipeline provision --context sandbox if those tools are missing from PATH.",
    "- Prefer repo package.json scripts (e.g. npm run build) over assuming npm is always on PATH.",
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
