import { describe, it, expect, beforeEach } from "bun:test";
import { StepHeartbeat } from "./step-heartbeat.ts";

describe("StepHeartbeat", () => {
  it("should emit heartbeats at regular intervals", async () => {
    const heartbeats: number[] = [];
    const hb = new StepHeartbeat((elapsed) => heartbeats.push(elapsed), {
      intervalMs: 50,
      minDurationMs: 25,
    });

    hb.start();
    await new Promise((resolve) => setTimeout(resolve, 200));
    hb.stop();

    // With 50ms interval over 200ms, expect ~4 heartbeats
    expect(heartbeats.length).toBeGreaterThanOrEqual(3);
    expect(heartbeats.length).toBeLessThanOrEqual(5);
  });

  it("should respect minDurationMs threshold", async () => {
    const heartbeats: number[] = [];
    const hb = new StepHeartbeat((elapsed) => heartbeats.push(elapsed), {
      intervalMs: 30,
      minDurationMs: 100, // high threshold
    });

    hb.start();
    await new Promise((resolve) => setTimeout(resolve, 60)); // less than threshold
    hb.stop();

    // Should not emit heartbeat since we haven't exceeded minDurationMs
    expect(heartbeats.length).toBe(0);
  });

  it("should emit heartbeat after minDurationMs is exceeded", async () => {
    const heartbeats: number[] = [];
    const hb = new StepHeartbeat((elapsed) => heartbeats.push(elapsed), {
      intervalMs: 30,
      minDurationMs: 50,
    });

    hb.start();
    await new Promise((resolve) => setTimeout(resolve, 150));
    hb.stop();

    // Should have emitted heartbeats once threshold was exceeded
    expect(heartbeats.length).toBeGreaterThanOrEqual(2);
  });

  it("should report increasing elapsed durations", async () => {
    const heartbeats: number[] = [];
    const hb = new StepHeartbeat((elapsed) => heartbeats.push(elapsed), {
      intervalMs: 40,
      minDurationMs: 20,
    });

    hb.start();
    await new Promise((resolve) => setTimeout(resolve, 160));
    hb.stop();

    // Elapsed times should be increasing
    for (let i = 1; i < heartbeats.length; i++) {
      expect(heartbeats[i]).toBeGreaterThanOrEqual(heartbeats[i - 1]);
    }
  });

  it("should use default config when not provided", () => {
    const heartbeats: number[] = [];
    const hb = new StepHeartbeat((elapsed) => heartbeats.push(elapsed));

    // Just verify that it constructs and starts without errors
    hb.start();
    hb.stop();

    expect(heartbeats.length).toBe(0); // None emitted in the immediate window
  });

});
