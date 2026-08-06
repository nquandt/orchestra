import { describe, expect, test } from "bun:test";
import type { WorkerContext } from "./context.js";
import { handleJobCommand } from "./service-bus.js";

function fakeCtx(overrides: Partial<Record<string, unknown>> = {}) {
  const errors: string[] = [];
  const logs: string[] = [];
  const setModeCalls: string[] = [];
  const ctx = {
    cfg: { jobId: "j1" },
    followUpQueue: [] as Array<{ text: string; origin?: string; resetContextBefore?: boolean }>,
    idleWake: null as (() => void) | null,
    harness: {
      setMode: async (mode: string) => {
        setModeCalls.push(mode);
      },
    },
    log: (msg: string) => logs.push(msg),
    logError: (msg: string) => errors.push(msg),
    ...overrides,
  };
  return { ctx: ctx as unknown as WorkerContext, errors, logs, setModeCalls };
}

describe("handleJobCommand: build_from_plan", () => {
  test("empty/invalid entries are logged and no-op", async () => {
    const { ctx, errors, setModeCalls } = fakeCtx();
    await handleJobCommand(ctx, { type: "build_from_plan", entries: [] });

    expect(errors.some((e) => e.includes("build_from_plan ignored"))).toBe(true);
    expect(setModeCalls).toHaveLength(0);
    expect(ctx.followUpQueue).toHaveLength(0);
  });

  test("valid entries switch to agent mode, then queue the plan as a follow-up", async () => {
    const { ctx, setModeCalls } = fakeCtx();
    const entries = [
      { content: "Read the code", priority: "high", status: "pending" },
      { content: "Fix the bug", priority: "medium", status: "pending" },
    ];

    await handleJobCommand(ctx, { type: "build_from_plan", entries, fresh: true, origin: "web" });

    expect(setModeCalls).toEqual(["agent"]);
    expect(ctx.followUpQueue).toHaveLength(1);
    expect(ctx.followUpQueue[0]?.origin).toBe("web");
    expect(ctx.followUpQueue[0]?.resetContextBefore).toBe(true);
    // Asserted as a prefix, not the whole string: formatPlanAsInstruction also appends a
    // reminder to keep the plan's statuses current, which is that function's own contract
    // to pin (see modes.test.ts), not this one's.
    expect(ctx.followUpQueue[0]?.text).toStartWith(
      "Execute the following plan:\n\n1. Read the code\n2. Fix the bug",
    );
  });

  test("fresh defaults to false when omitted", async () => {
    const { ctx } = fakeCtx();
    await handleJobCommand(ctx, {
      type: "build_from_plan",
      entries: [{ content: "Do it", priority: "medium", status: "pending" }],
    });

    expect(ctx.followUpQueue[0]?.resetContextBefore).toBe(false);
  });

  test("wakes an idle waiter so the follow-up runs without waiting for the idle timeout", async () => {
    let woken = false;
    const { ctx } = fakeCtx({ idleWake: () => { woken = true; } });
    await handleJobCommand(ctx, {
      type: "build_from_plan",
      entries: [{ content: "Do it", priority: "medium", status: "pending" }],
    });

    expect(woken).toBe(true);
  });
});
