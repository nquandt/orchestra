import { describe, expect, test } from "bun:test";
import { runStartupValidation } from "./pipeline-pre-push.js";
import type { WorkerContext } from "./context.js";
import type { Config } from "./config.js";

function mockCtx(overrides: Partial<{ skipValidation: boolean; repoDir: string }> = {}): WorkerContext {
  const cfg = {
    jobId: "testjob123456",
    repoDir: overrides.repoDir ?? "/tmp/no-git",
    scratchDir: "/tmp/scratch",
    scriptScratchDir: "/tmp/scratch/scripts",
    prompt: "do something",
    workBranch: "orchestra/test",
    trunkBranch: "main",
  } as Config;

  const logs: string[] = [];
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];

  const ctx = {
    cfg,
    log: (msg: string) => logs.push(msg),
    logError: (msg: string) => logs.push(`ERR:${msg}`),
    emit: async (type: string, data: Record<string, unknown>) => {
      events.push({ type, data });
    },
    lastValidation: null,
    validationAttempts: 0,
  } as unknown as WorkerContext;

  if (overrides.skipValidation) process.env.ORCHESTRA_SKIP_VALIDATION = "1";
  else delete process.env.ORCHESTRA_SKIP_VALIDATION;

  return ctx;
}

describe("runStartupValidation", () => {
  test("skips when ORCHESTRA_SKIP_VALIDATION=1", async () => {
    const ctx = mockCtx({ skipValidation: true });
    const result = await runStartupValidation(ctx);
    expect(result.ran).toBe(false);
    expect(result.blocked).toBe(false);
    expect(result.message).toContain("ORCHESTRA_SKIP_VALIDATION");
  });

  test("skips when repo has no git directory", async () => {
    const ctx = mockCtx({ repoDir: "/tmp/no-git-here" });
    const result = await runStartupValidation(ctx);
    expect(result.ran).toBe(false);
    expect(result.blocked).toBe(false);
    expect(result.message).toContain("no git repository");
  });
});
