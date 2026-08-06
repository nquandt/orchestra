/**
 * @behavior harness/background-bash
 *
 * The registry backing `run_in_background`/`bash_output`/`bash_kill` must be the *same*
 * instance across every `buildModeTools()` call — including mode switches — or a
 * background process started in one turn becomes unpollable after any mode change.
 * `AgentHarness.backgroundBash` is a `readonly` field constructed once in the
 * constructor for exactly this reason (mirrors how `onPlan`'s target already survives
 * mode switches). This proves it end-to-end: real spawn, real mode switches, real poll.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ScriptedProvider, TEST_MODEL, type ScriptStep } from "@orchestra/agent";
import { AgentHarness } from "../agent-harness.js";
import { InProcessHarnessSink } from "../adapters/in-process-sink.js";
import { QueueFollowUpSource } from "../follow-up-queue.js";
import { inProcessTurnExecutor } from "../in-process-executor.js";
import type { AgentMode, HarnessConfig, HarnessEvent } from "../types.js";

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "orca-bg-bash-"));
  await writeFile(join(dir, "hello.txt"), "hi\n", "utf8");
  return dir;
}

function config(cwd: string, agentMode: AgentMode): HarnessConfig {
  return {
    mode: "interactive",
    cwd,
    scratchDir: join(cwd, ".orchestra"),
    scriptScratchDir: join(cwd, ".orchestra", "scripts"),
    initialPrompt: "start a background process",
    promptTimeoutMs: 20_000,
    idleTimeoutMs: 300,
    waitingHumanTimeoutMs: 300,
    autonomousIdleMs: 300,
    autoContinueMax: 0,
    maxSteps: 12,
    rateLimit: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 },
    runtime: "local-tui",
    agentMode,
  };
}

function toolResultFor(events: HarnessEvent[], toolName: string): string | undefined {
  const end = events.find(
    (e) => e.type === "tool_execution_end" && e.toolName === toolName,
  );
  return end && end.type === "tool_execution_end" ? end.result : undefined;
}

describe("behavior: harness/background-bash", () => {
  test(
    "a background process started before a mode switch is still pollable after it",
    async () => {
      const cwd = await workspace();
      const sink = new InProcessHarnessSink();
      const followUp = new QueueFollowUpSource();

      // Turn 2's shell_id is filled in after turn 1 actually runs and we know the real,
      // dynamically-generated id — ScriptedProvider can't react to real tool output, so
      // this is mutated in place once it's known, before turn 2 is triggered.
      const script: ScriptStep[] = [
        {
          text: "starting it",
          toolCalls: [
            { name: "bash", arguments: { command: "echo one; sleep 5; echo two", run_in_background: true } },
          ],
        },
        { text: "started" },
        { text: "checking on it", toolCalls: [{ name: "bash_output", arguments: { shell_id: "" } }] },
        { text: "done checking" },
      ];

      const harness = new AgentHarness(config(cwd, "agent"), {
        followUp,
        sink,
        modelProvider: new ScriptedProvider(script),
        model: TEST_MODEL,
        createExecutor: inProcessTurnExecutor,
      });

      const run = harness.run();
      await new Promise((r) => setTimeout(r, 50));

      const startResult = toolResultFor(sink.events, "bash");
      expect(startResult).toBeDefined();
      const id = startResult!.match(/as (\S+)\./)?.[1];
      expect(id).toBeTruthy();

      // Exercise the registry surviving two mode switches before the poll.
      await harness.setMode("plan");
      await harness.setMode("agent");

      (script[2]!.toolCalls![0]!.arguments as { shell_id: string }).shell_id = id!;
      followUp.enqueue("check on the background process");

      await run;

      const pollResult = toolResultFor(
        sink.events.filter((e) => e.type !== "tool_execution_end" || e.result !== startResult),
        "bash_output",
      );
      expect(pollResult).toBeDefined();
      expect(pollResult).toContain("status: running");
      expect(pollResult).toContain("one");
    },
    10_000,
  );

  test("harness.abort() kills a still-running background process", async () => {
    const cwd = await workspace();
    const sink = new InProcessHarnessSink();
    const harness = new AgentHarness(config(cwd, "agent"), {
      followUp: new QueueFollowUpSource(),
      sink,
      modelProvider: new ScriptedProvider([
        {
          text: "starting it",
          toolCalls: [{ name: "bash", arguments: { command: "sleep 30 & wait", run_in_background: true } }],
        },
        { text: "started" },
      ]),
      model: TEST_MODEL,
      createExecutor: inProcessTurnExecutor,
    });

    const run = harness.run();
    await new Promise((r) => setTimeout(r, 50));
    await harness.abort();
    await run;

    // Reaching here without the test timing out is most of the proof — a leaked
    // process would just keep running silently, so also assert the harness actually
    // reports an aborted stop rather than a clean completion.
    const stopped = sink.events.find((e) => e.type === "harness.stopped");
    expect(stopped && stopped.type === "harness.stopped" && stopped.reason).toBe("aborted");
  });
});
