import { describe, expect, test } from "bun:test";
import { buildBashTool } from "./bash.js";

const ctx = { cwd: process.cwd(), toolCallId: "t1" };
const bashTool = buildBashTool();

describe("bashTool", () => {
  test("runs a command and returns its stdout", async () => {
    const result = await bashTool.execute({ command: "echo hello" }, ctx);
    expect(result.isError).toBe(false);
    expect(result.content).toContain("hello");
  });

  test("a non-zero exit is reported as an error with the exit code", async () => {
    const result = await bashTool.execute({ command: "exit 3" }, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toContain("[exit code 3]");
  });

  test(
    // Regression for the 3bfc/cd46 sessions: `npm start` (vite) kept running after its
    // parent shell was killed on timeout, holding the inherited stdout pipe open forever
    // and hanging the whole turn. `sleep 5 & wait` reproduces the same shape without
    // depending on npm/vite: bash backgrounds a genuinely separate child process and
    // waits on it in the foreground, so — as with `npm` forking `vite` — killing only
    // the top-level `bash -c` process (the pre-fix behavior) would leave the child alive,
    // still holding the inherited stdout pipe open, and the read would hang until the
    // child exited on its own.
    "a timeout kills the whole process group, so a backgrounded child can't hang the call",
    async () => {
      const start = Date.now();
      const result = await bashTool.execute(
        { command: "echo started; sleep 5 & wait", timeout_ms: 150 },
        ctx,
      );
      const elapsed = Date.now() - start;

      // The whole point of killing the process *group* (not just the shell) is that this
      // resolves well before the 2000ms hard-deadline fallback — proving the group kill,
      // not the safety net, is what unblocked it.
      expect(elapsed).toBeLessThan(1500);
      expect(result.content).toContain("started");
      expect(result.isError).toBe(true);
    },
    5000,
  );

  test("working directory not found is reported without blaming the shell binary", async () => {
    const result = await bashTool.execute({ command: "ls", cwd: "does-not-exist" }, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toContain("working directory not found");
  });

  test("run_in_background without a registry is refused, not silently ignored", async () => {
    const result = await bashTool.execute({ command: "sleep 5", run_in_background: true }, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toContain("not available in this mode");
  });
});
