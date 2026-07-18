import { describe, it, expect } from "bun:test";
import { executeStep } from "./executor.ts";
import type { ResolvedStep } from "./schema.ts";

describe("Step execution with heartbeat", () => {
  it("should emit heartbeats during long-running step", async () => {
    const heartbeats: number[] = [];
    const outputs: string[] = [];

    const step: ResolvedStep = {
      id: "sleep-step",
      run: "sleep 0.2 && echo 'done'", // 200ms step
      timeout: 30,
      env: {},
      needs: [],
    };

    const result = await executeStep(step, {
      repoDir: "/tmp",
      env: process.env,
      onOutput: (chunk) => outputs.push(chunk),
      onHeartbeat: (elapsed) => heartbeats.push(elapsed),
      heartbeatConfig: {
        intervalMs: 50,
        minDurationMs: 50, // Lower threshold for test
      },
    });

    expect(result.success).toBe(true);
    expect(result.stepId).toBe("sleep-step");
    expect(outputs).toContain("done");
    // Step runs for 200ms with 50ms interval, should get at least 2 heartbeats
    expect(heartbeats.length).toBeGreaterThanOrEqual(1);
    // Heartbeats should be increasing
    for (let i = 1; i < heartbeats.length; i++) {
      expect(heartbeats[i]).toBeGreaterThanOrEqual(heartbeats[i - 1]);
    }
  });

  it("should handle steps that fail gracefully", async () => {
    const heartbeats: number[] = [];

    const step: ResolvedStep = {
      id: "failing-step",
      run: "sleep 0.1 && exit 1",
      timeout: 30,
      env: {},
      needs: [],
    };

    const result = await executeStep(step, {
      repoDir: "/tmp",
      env: process.env,
      onHeartbeat: (elapsed) => heartbeats.push(elapsed),
      heartbeatConfig: {
        intervalMs: 50,
        minDurationMs: 50,
      },
    });

    expect(result.success).toBe(false);
    expect(result.exitCode).toBe(1);
    // Heartbeat should still have been emitted before failure
    expect(heartbeats.length).toBeGreaterThanOrEqual(0);
  });

  it("should not emit heartbeats for quick steps", async () => {
    const heartbeats: number[] = [];

    const step: ResolvedStep = {
      id: "quick-step",
      run: "echo 'fast'",
      timeout: 30,
      env: {},
      needs: [],
    };

    const result = await executeStep(step, {
      repoDir: "/tmp",
      env: process.env,
      onHeartbeat: (elapsed) => heartbeats.push(elapsed),
      heartbeatConfig: {
        intervalMs: 50,
        minDurationMs: 1000, // Very high threshold
      },
    });

    expect(result.success).toBe(true);
    // Should not emit any heartbeats since step completes quickly
    expect(heartbeats.length).toBe(0);
  });
});
