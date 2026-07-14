/**
 * In-session validation retry: when the agent reaches full completion (the
 * harness idle wait expires with no follow-up), run the pre-push validation
 * gate while the session is still alive. On a strict-mode failure, inject the
 * failure report back into the conversation as a follow-up turn — same idea as
 * the TUI /validate command — so the agent can fix and re-validate without a
 * new sandbox. After ORCHESTRA_VALIDATION_MAX_ATTEMPTS the worker gives up,
 * the job fails, and the failure→task loop escalates to a human.
 */

import type { FollowUpMessage, FollowUpSource } from "@orchestra/harness";
import type { WorkerContext } from "./context.js";
import type { PrePushValidationResult } from "./pipeline-pre-push.js";

export function buildValidationFixPrompt(
  result: PrePushValidationResult,
  attempt: number,
  maxAttempts: number,
): string {
  const parts = [
    `Pre-push validation failed (fix attempt ${attempt} of ${maxAttempts}). ` +
      `Your changes cannot be pushed until the repo's validation pipeline passes.`,
    "",
    result.message ?? "Validation failed.",
  ];
  if (result.failedStep) parts.push("", `Failed step: ${result.failedStep}`);
  if (result.failureOutput) parts.push("", "Output:", "```", result.failureOutput, "```");
  parts.push(
    "",
    "Fix the underlying problem (do not disable or skip validation steps), then finish your turn. " +
      "The full validation workflow will run again automatically when you are done.",
  );
  return parts.join("\n");
}

/**
 * FollowUpSource decorator: passes real follow-ups through untouched; at idle
 * expiry (agent fully complete) runs a full validation and either lets the
 * harness end or injects a fix prompt.
 */
export class ValidatingFollowUpSource implements FollowUpSource {
  constructor(
    private readonly inner: FollowUpSource,
    private readonly ctx: WorkerContext,
    private readonly runValidation: (ctx: WorkerContext) => Promise<PrePushValidationResult>,
  ) {}

  enqueue(text: string): void {
    this.inner.enqueue?.(text);
  }

  cancel(): void {
    this.inner.cancel?.();
  }

  async waitForFollowUp(ms: number): Promise<string | FollowUpMessage | null> {
    const next = await this.inner.waitForFollowUp(ms);
    if (next !== null) {
      // A new turn is about to run — any previous validation result is stale.
      this.ctx.lastValidation = null;
      return next;
    }

    // Idle expired: the agent is fully done. Validate while the session lives.
    if (this.ctx.shuttingDown) return null;
    if (this.ctx.lastNeedsHuman) return null; // agent escalated to a human — don't auto-inject
    if (this.ctx.lastValidation) return null; // already validated this quiescent state

    const maxAttempts = this.ctx.cfg.validationMaxAttempts;
    const result = await this.runValidation(this.ctx);
    this.ctx.lastValidation = result;

    if (!result.blocked) return null; // passed / warn / skipped — let shutdown push

    if (this.ctx.validationAttempts >= maxAttempts) {
      this.ctx.log(
        `Validation still failing after ${this.ctx.validationAttempts} fix attempt(s) — escalating to human`,
      );
      await this.ctx.emit("validation.exhausted", {
        type: "validation.exhausted",
        jobId: this.ctx.cfg.jobId,
        attempts: this.ctx.validationAttempts,
        maxAttempts,
        failedStep: result.failedStep,
        message: result.message,
      });
      return null; // shutdown reuses ctx.lastValidation → blocked → job fails
    }

    this.ctx.validationAttempts++;
    this.ctx.log(
      `Validation blocked (${result.failedStep ?? "unknown step"}) — injecting fix attempt ${this.ctx.validationAttempts}/${maxAttempts}`,
    );
    await this.ctx.emit("validation.retry", {
      type: "validation.retry",
      jobId: this.ctx.cfg.jobId,
      attempt: this.ctx.validationAttempts,
      maxAttempts,
      failedStep: result.failedStep,
      message: result.message,
    });

    // The fix turn will change the repo; force a fresh run at the next idle.
    this.ctx.lastValidation = null;
    return buildValidationFixPrompt(result, this.ctx.validationAttempts, maxAttempts);
  }
}
