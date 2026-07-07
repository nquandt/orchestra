/**
 * @behavior harness/scripted-turn
 * Spec: spec/behaviors/harness/scripted-turn.md
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentHarness, InProcessHarnessSink, QueueFollowUpSource } from "../index.js";
import { ScriptedProvider, TEST_MODEL } from "@orchestra/agent";
import type { HarnessConfig } from "../src/types.js";

function baseHarnessConfig(cwd: string): HarnessConfig {
  return {
    mode: "interactive",
    cwd,
    scratchDir: join(cwd, ".orchestra"),
    scriptScratchDir: join(cwd, ".orchestra", "scripts"),
    initialPrompt: "say hello",
    promptTimeoutMs: 5_000,
    idleTimeoutMs: 20,
    waitingHumanTimeoutMs: 20,
    autonomousIdleMs: 5_000,
    autoContinueMax: 0,
    rateLimit: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 },
    runtime: "local-tui",
  };
}

describe("behavior: harness/scripted-turn", () => {
  test("emits harness events for a scripted assistant reply", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "orca-harness-"));
    const sink = new InProcessHarnessSink();
    const provider = new ScriptedProvider([{ text: "Harness hello." }]);

    const harness = new AgentHarness(baseHarnessConfig(cwd), {
      followUp: new QueueFollowUpSource(),
      sink,
      modelProvider: provider,
      model: TEST_MODEL,
    });

    await harness.run();

    expect(sink.events.some((e) => e.type === "harness.started")).toBe(true);
    expect(
      sink.events.some(
        (e) => e.type === "message_update" && e.assistantMessageEvent?.type === "text_delta",
      ),
    ).toBe(true);
    expect(sink.events.some((e) => e.type === "agent_end" && !e.hasError)).toBe(true);
  });
});
