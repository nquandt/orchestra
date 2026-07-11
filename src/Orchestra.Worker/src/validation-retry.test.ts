import { describe, expect, test } from "bun:test";
import type { WorkerContext } from "./context.js";
import type { PrePushValidationResult } from "./pipeline-pre-push.js";
import { ValidatingFollowUpSource, buildValidationFixPrompt } from "./validation-retry.js";

function fakeCtx(overrides: Partial<Record<string, unknown>> = {}) {
  const emitted: Array<{ type: string; data: unknown }> = [];
  const ctx = {
    cfg: { jobId: "j1", validationMaxAttempts: 3 },
    shuttingDown: false,
    lastNeedsHuman: false,
    lastValidation: null as PrePushValidationResult | null,
    validationAttempts: 0,
    log: () => {},
    emit: async (type: string, data: unknown) => {
      emitted.push({ type, data });
    },
    ...overrides,
  };
  return { ctx: ctx as unknown as WorkerContext, emitted };
}

function fakeInner(results: Array<string | null>) {
  return {
    enqueue: () => {},
    waitForFollowUp: async () => results.shift() ?? null,
  };
}

const blocked: PrePushValidationResult = {
  ran: true,
  blocked: true,
  success: false,
  message: "validate failed at typecheck",
  failedStep: "typecheck",
  failureOutput: "src/foo.ts(3,1): error TS2322",
};
const passed: PrePushValidationResult = { ran: true, blocked: false, success: true };

describe("ValidatingFollowUpSource", () => {
  test("passes real follow-ups through and clears stale validation state", async () => {
    const { ctx } = fakeCtx({ lastValidation: passed });
    const source = new ValidatingFollowUpSource(fakeInner(["do more work"]), ctx, async () => {
      throw new Error("should not validate while follow-ups arrive");
    });
    expect(await source.waitForFollowUp(1000)).toBe("do more work");
    expect(ctx.lastValidation).toBeNull();
  });

  test("validates at idle expiry and ends the session when passing", async () => {
    const { ctx } = fakeCtx();
    let runs = 0;
    const source = new ValidatingFollowUpSource(fakeInner([null]), ctx, async () => {
      runs++;
      return passed;
    });
    expect(await source.waitForFollowUp(1000)).toBeNull();
    expect(runs).toBe(1);
    expect(ctx.lastValidation).toEqual(passed); // shutdown reuses this — no double run
  });

  test("injects a fix prompt on strict failure and emits validation.retry", async () => {
    const { ctx, emitted } = fakeCtx();
    const source = new ValidatingFollowUpSource(fakeInner([null]), ctx, async () => blocked);
    const prompt = await source.waitForFollowUp(1000);
    expect(prompt).toContain("fix attempt 1 of 3");
    expect(prompt).toContain("typecheck");
    expect(prompt).toContain("error TS2322");
    expect(ctx.validationAttempts).toBe(1);
    expect(ctx.lastValidation).toBeNull(); // fix turn changes the repo — revalidate later
    expect(emitted.map((e) => e.type)).toContain("validation.retry");
  });

  test("gives up after max attempts and emits validation.exhausted", async () => {
    const { ctx, emitted } = fakeCtx({ validationAttempts: 3 });
    const source = new ValidatingFollowUpSource(fakeInner([null]), ctx, async () => blocked);
    expect(await source.waitForFollowUp(1000)).toBeNull();
    expect(ctx.lastValidation).toEqual(blocked); // shutdown sees blocked → job fails
    expect(emitted.map((e) => e.type)).toContain("validation.exhausted");
  });

  test("does not inject when the agent escalated to a human", async () => {
    const { ctx } = fakeCtx({ lastNeedsHuman: true });
    const source = new ValidatingFollowUpSource(fakeInner([null]), ctx, async () => {
      throw new Error("should not validate on HITL idle expiry");
    });
    expect(await source.waitForFollowUp(1000)).toBeNull();
  });

  test("skips revalidation of an already-validated quiescent state", async () => {
    const { ctx } = fakeCtx({ lastValidation: passed });
    const source = new ValidatingFollowUpSource(fakeInner([null]), ctx, async () => {
      throw new Error("should not revalidate unchanged state");
    });
    expect(await source.waitForFollowUp(1000)).toBeNull();
  });
});

describe("buildValidationFixPrompt", () => {
  test("includes step, output, and anti-bypass instruction", () => {
    const prompt = buildValidationFixPrompt(blocked, 2, 3);
    expect(prompt).toContain("fix attempt 2 of 3");
    expect(prompt).toContain("Failed step: typecheck");
    expect(prompt).toContain("error TS2322");
    expect(prompt).toContain("do not disable or skip validation steps");
  });
});
