/**
 * @behavior harness/build-from-plan
 *
 * "Build": act on a plan published in `plan` mode without a new session. These assert
 * the follow-up loop's handling of `FollowUpMessage.resetContextBefore` — the harness
 * primitive `build_from_plan` (Orchestra.Worker/src/service-bus.ts) is built on. That
 * command itself lives one layer up and isn't exercised here; this pins what the
 * harness does with the reset flag once queued, same split as `plan-mode.behavior.test.ts`
 * pinning the harness's mode-gating without the API/Worker layers above it.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ScriptedProvider, TEST_MODEL, type Message } from "@orchestra/agent";
import { AgentHarness } from "../agent-harness.js";
import { InProcessHarnessSink } from "../adapters/in-process-sink.js";
import { inProcessTurnExecutor } from "../in-process-executor.js";
import type { AgentMode, FollowUpMessage, FollowUpSource, HarnessConfig } from "../types.js";

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "orca-build-"));
  await writeFile(join(dir, "hello.txt"), "original contents\n", "utf8");
  return dir;
}

/** Hands the harness exactly one follow-up, then signals idle (like a real session would). */
class OneShotFollowUp implements FollowUpSource {
  private delivered = false;
  constructor(private readonly item: FollowUpMessage) {}
  enqueue(): void {}
  async waitForFollowUp(): Promise<FollowUpMessage | null> {
    if (this.delivered) return null;
    this.delivered = true;
    return this.item;
  }
}

function config(cwd: string, agentMode: AgentMode): HarnessConfig {
  return {
    mode: "interactive",
    cwd,
    scratchDir: join(cwd, ".orchestra"),
    scriptScratchDir: join(cwd, ".orchestra", "scripts"),
    initialPrompt: "investigate and plan",
    promptTimeoutMs: 20_000,
    idleTimeoutMs: 20,
    waitingHumanTimeoutMs: 20,
    autonomousIdleMs: 20,
    autoContinueMax: 0,
    maxSteps: 12,
    rateLimit: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 },
    runtime: "local-tui",
    agentMode,
  };
}

describe("behavior: harness/build-from-plan", () => {
  test("resetContextBefore: true emits harness.context_reset and composes only the plan turn", async () => {
    const cwd = await workspace();
    const sink = new InProcessHarnessSink();
    const provider = new ScriptedProvider([
      { text: "here is what I found investigating" },
      { text: "building the plan" },
    ]);
    const harness = new AgentHarness(config(cwd, "plan"), {
      followUp: new OneShotFollowUp({
        text: "Execute the following plan:\n\n1. Fix it",
        resetContextBefore: true,
      }),
      sink,
      modelProvider: provider,
      model: TEST_MODEL,
      createExecutor: inProcessTurnExecutor,
    });

    await harness.run();

    const reset = sink.events.find((e) => e.type === "harness.context_reset");
    expect(reset).toBeDefined();

    // The reset happens right before the paired prompt(), so the second (and last)
    // streamTurn call the fake model saw carries only the plan message.
    const lastMessages = provider.lastMessages as Message[];
    expect(lastMessages).toEqual([
      { role: "user", content: "Execute the following plan:\n\n1. Fix it" },
    ]);
  });

  test("resetContextBefore: false (or absent) keeps full history in the follow-up turn", async () => {
    const cwd = await workspace();
    const sink = new InProcessHarnessSink();
    const provider = new ScriptedProvider([
      { text: "here is what I found investigating" },
      { text: "building the plan" },
    ]);
    const harness = new AgentHarness(config(cwd, "plan"), {
      followUp: new OneShotFollowUp({ text: "Execute the following plan:\n\n1. Fix it" }),
      sink,
      modelProvider: provider,
      model: TEST_MODEL,
      createExecutor: inProcessTurnExecutor,
    });

    await harness.run();

    expect(sink.events.some((e) => e.type === "harness.context_reset")).toBe(false);
    const lastMessages = provider.lastMessages as Message[];
    const texts = lastMessages.filter((m) => m.role === "user").map((m) => m.content);
    expect(texts.some((t) => t.includes("investigate and plan"))).toBe(true);
    expect(texts).toContain("Execute the following plan:\n\n1. Fix it");
  });
});
