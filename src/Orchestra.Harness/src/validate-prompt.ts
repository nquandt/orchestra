import { agentValidateCommand } from "./orca-cli-self.js";

export interface ValidateStepReport {
  id: string;
  run: string;
  success: boolean;
  exitCode?: number;
  skippedReason?: string;
  output: string;
}

export interface ValidateRunReport {
  workflow: string;
  context: string;
  success: boolean;
  failedStep?: string;
  message?: string;
  steps: ValidateStepReport[];
}

function tailText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `…${trimmed.slice(-maxChars)}`;
}

/**
 * Structured follow-up when workspace validation fails — same session, not a fork.
 * Scoped to the failure: metadata for all steps, full output only for the failed step.
 */
export function buildValidateResolvePrompt(opts: {
  report: ValidateRunReport;
  sessionGoal?: string;
  maxOutputChars?: number;
}): string {
  const maxOutputChars = opts.maxOutputChars ?? 4000;
  const validateCmd = agentValidateCommand();
  const failed =
    opts.report.steps.find((step) => step.id === opts.report.failedStep) ??
    opts.report.steps.find((step) => !step.success && !step.skippedReason);

  const passed = opts.report.steps.filter((step) => step.success && !step.skippedReason);
  const skipped = opts.report.steps.filter((step) => step.skippedReason);

  const parts = [
    `Workspace validation failed. Fix the failed step below, then re-run \`${validateCmd}\` before finishing.`,
    "Stay on the current task — do not start unrelated exploration.",
    opts.sessionGoal?.trim() ? `Session goal:\n${opts.sessionGoal.trim()}` : null,
    `Failed workflow: ${opts.report.workflow} (${opts.report.context})`,
    opts.report.failedStep ? `Failed step: ${opts.report.failedStep}` : null,
    failed?.run ? `Command: ${failed.run}` : null,
    opts.report.message ? `Summary: ${opts.report.message}` : null,
  ];

  if (passed.length > 0) {
    parts.push(`Steps that already passed: ${passed.map((step) => step.id).join(", ")}`);
  }
  if (skipped.length > 0) {
    parts.push(
      `Steps skipped: ${skipped.map((step) => `${step.id} (${step.skippedReason})`).join("; ")}`,
    );
  }

  const output = failed?.output ? tailText(failed.output, maxOutputChars) : "";
  if (output) {
    parts.push(`Failure output (failed step only, tail):\n\`\`\`\n${output}\n\`\`\``);
  }

  parts.push(`Implement the minimal fix, then re-run \`${validateCmd}\` to confirm.`);

  return parts.filter(Boolean).join("\n\n");
}
