import { describe, expect, test } from "bun:test";
import { buildBashTool } from "./bash.js";
import {
  buildBashKillTool,
  buildBashOutputTool,
  createBackgroundBashRegistry,
} from "./background-bash.js";

const ctx = { cwd: process.cwd(), toolCallId: "t1" };

function waitFor(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

describe("background bash", () => {
  test("run_in_background returns immediately with a shell_id", async () => {
    const registry = createBackgroundBashRegistry();
    const bash = buildBashTool(registry);

    const start = Date.now();
    const result = await bash.execute({ command: "sleep 2", run_in_background: true }, ctx);
    const elapsed = Date.now() - start;

    expect(elapsed).toBeLessThan(500);
    expect(result.isError).toBe(false);
    expect(result.content).toMatch(/Started in background as (bg-\S+)/);
  });

  test("bash_output on a running process reports status: running with partial output", async () => {
    const registry = createBackgroundBashRegistry();
    const bash = buildBashTool(registry);
    const bashOutput = buildBashOutputTool(registry);

    const started = await bash.execute(
      { command: "echo first; sleep 1; echo second", run_in_background: true },
      ctx,
    );
    const id = started.content.match(/as (\S+)\./)![1];

    await waitFor(200);
    const poll = await bashOutput.execute({ shell_id: id }, ctx);
    expect(poll.isError).toBe(false);
    expect(poll.content).toContain("status: running");
    expect(poll.content).toContain("first");
    expect(poll.content).not.toContain("second"); // hasn't printed yet
  });

  test("a second poll returns only output new since the first poll", async () => {
    const registry = createBackgroundBashRegistry();
    const bash = buildBashTool(registry);
    const bashOutput = buildBashOutputTool(registry);

    const started = await bash.execute(
      { command: "echo first; sleep 0.3; echo second", run_in_background: true },
      ctx,
    );
    const id = started.content.match(/as (\S+)\./)![1];

    await waitFor(150);
    const firstPoll = await bashOutput.execute({ shell_id: id }, ctx);
    expect(firstPoll.content).toContain("first");
    expect(firstPoll.content).not.toContain("second");

    await waitFor(400);
    const secondPoll = await bashOutput.execute({ shell_id: id }, ctx);
    // Only the new-since-last-poll output — "first" must not be resent.
    expect(secondPoll.content).not.toContain("first");
    expect(secondPoll.content).toContain("second");
  });

  test("status reports exited with exit code once the process finishes", async () => {
    const registry = createBackgroundBashRegistry();
    const bash = buildBashTool(registry);
    const bashOutput = buildBashOutputTool(registry);

    const started = await bash.execute({ command: "exit 7", run_in_background: true }, ctx);
    const id = started.content.match(/as (\S+)\./)![1];

    await waitFor(200);
    const poll = await bashOutput.execute({ shell_id: id }, ctx);
    expect(poll.content).toContain("status: exited (exit code 7)");
  });

  test(
    "bash_kill actually kills the whole process group, not just the shell",
    async () => {
      const registry = createBackgroundBashRegistry();
      const bash = buildBashTool(registry);
      const bashKill = buildBashKillTool(registry);
      const bashOutput = buildBashOutputTool(registry);

      // Same shape as bash.test.ts's group-kill regression: a backgrounded child the
      // shell waits on, distinct from the shell's own PID.
      const started = await bash.execute(
        { command: "echo started; sleep 5 & wait", run_in_background: true },
        ctx,
      );
      const id = started.content.match(/as (\S+)\./)![1];
      await waitFor(100);

      const killed = await bashKill.execute({ shell_id: id }, ctx);
      expect(killed.isError).toBe(false);
      expect(killed.content).toContain("killed");

      await waitFor(100);
      const poll = await bashOutput.execute({ shell_id: id }, ctx);
      expect(poll.content).toContain("status: killed");
    },
    5000,
  );

  test("killing an already-exited process is a no-op success, not an error", async () => {
    const registry = createBackgroundBashRegistry();
    const bash = buildBashTool(registry);
    const bashKill = buildBashKillTool(registry);

    const started = await bash.execute({ command: "true", run_in_background: true }, ctx);
    const id = started.content.match(/as (\S+)\./)![1];
    await waitFor(200);

    const killed = await bashKill.execute({ shell_id: id }, ctx);
    expect(killed.isError).toBe(false);
    expect(killed.content).toContain("already exited");
  });

  test("bash_output on an unknown shell_id is an error", async () => {
    const registry = createBackgroundBashRegistry();
    const bashOutput = buildBashOutputTool(registry);
    const result = await bashOutput.execute({ shell_id: "does-not-exist" }, ctx);
    expect(result.isError).toBe(true);
  });

  test("bash_kill on an unknown shell_id is an error", async () => {
    const registry = createBackgroundBashRegistry();
    const bashKill = buildBashKillTool(registry);
    const result = await bashKill.execute({ shell_id: "does-not-exist" }, ctx);
    expect(result.isError).toBe(true);
  });

  test(
    "a poll exceeding the per-call cap truncates and still advances past the whole new segment",
    async () => {
      const registry = createBackgroundBashRegistry();
      const bash = buildBashTool(registry);
      const bashOutput = buildBashOutputTool(registry);

      // Print well over MAX_POLL_CHARS (4000) in one go.
      const started = await bash.execute(
        { command: "for i in $(seq 1 2000); do echo line$i; done", run_in_background: true },
        ctx,
      );
      const id = started.content.match(/as (\S+)\./)![1];
      await waitFor(500);

      const poll = await bashOutput.execute({ shell_id: id }, ctx);
      expect(poll.content).toContain("[truncated]");

      // Nothing left over from the truncated segment on the next poll — the cursor
      // advanced past all of it, not just what was returned.
      await waitFor(100);
      const nextPoll = await bashOutput.execute({ shell_id: id }, ctx);
      expect(nextPoll.content).not.toContain("line1\n");
    },
    5000,
  );
});
