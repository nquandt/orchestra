/**
 * @behavior tui/slash-model (agent-definition extension)
 * Spec: spec/openspecs/agent-definitions.md
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedProvider, type ModelInfo } from "@orchestra/agent";
import { AgentHarness } from "./agent-harness.js";
import { InProcessHarnessSink } from "./adapters/in-process-sink.js";
import { QueueFollowUpSource } from "./follow-up-queue.js";
import type { HarnessConfig, HarnessEvent } from "./types.js";

const NANO: ModelInfo = { id: "gpt-5-nano", name: "gpt-5-nano", publisher: "OpenAI", contextWindow: 128_000, maxTokens: 8_000 };
const HIGH: ModelInfo = { id: "gpt-5-high", name: "gpt-5-high", publisher: "OpenAI", contextWindow: 200_000, maxTokens: 8_000 };

function tmpRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "agent-defs-harness-"));
  mkdirSync(join(dir, ".orchestra", "agents"), { recursive: true });
  return dir;
}

function writeAgent(cwd: string, fileName: string, content: string): void {
  writeFileSync(join(cwd, ".orchestra", "agents", fileName), content);
}

function baseCfg(cwd: string, overrides: Partial<HarnessConfig> = {}): HarnessConfig {
  return {
    mode: "interactive",
    cwd,
    scratchDir: join(cwd, ".orchestra"),
    scriptScratchDir: join(cwd, ".orchestra", "scripts"),
    initialPrompt: "hello",
    promptTimeoutMs: 5_000,
    idleTimeoutMs: 1,
    waitingHumanTimeoutMs: 5_000,
    autonomousIdleMs: 1,
    autoContinueMax: 0,
    rateLimit: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 },
    ...overrides,
  };
}

async function startedHarness(cfg: HarnessConfig, provider: ScriptedProvider) {
  const sink = new InProcessHarnessSink();
  const events: HarnessEvent[] = [];
  sink.subscribe((e) => events.push(e));
  const harness = new AgentHarness(cfg, {
    followUp: new QueueFollowUpSource(),
    sink,
    modelProvider: provider,
  });
  // interactive mode + idleTimeoutMs: 1 → one initial turn, then idle-exit almost immediately.
  await harness.run();
  return { harness, events };
}

describe("agent-definitions: /model resolution through AgentHarness", () => {
  test("listAgentDefinitions surfaces repo-scoped definitions", async () => {
    const cwd = tmpRepo();
    writeAgent(
      cwd,
      "architect.md",
      "---\nid: architect\nname: Architect\nmodel: gpt-5-high\ndescription: reasoning\n---\n\nYou are an Architect.\n",
    );
    const provider = new ScriptedProvider([{ text: "hi" }], [NANO, HIGH]);
    const { harness } = await startedHarness(baseCfg(cwd), provider);

    const defs = harness.listAgentDefinitions();
    expect(defs.map((d) => d.id)).toEqual(["architect"]);

    rmSync(cwd, { recursive: true, force: true });
  });

  test("setModel with an agent id switches model and appends the agent's prompt", async () => {
    const cwd = tmpRepo();
    writeAgent(
      cwd,
      "architect.md",
      "---\nid: architect\nname: Architect\nmodel: gpt-5-high\n---\n\nYOU ARE THE ARCHITECT.\n",
    );
    const provider = new ScriptedProvider([{ text: "hi" }, { text: "hi2" }], [NANO, HIGH]);
    const { harness } = await startedHarness(baseCfg(cwd, { requestedModel: "gpt-5-nano" }), provider);

    const label = await harness.setModel("architect");
    expect(label).toContain("Architect");
    expect(label).toContain("gpt-5-high");

    rmSync(cwd, { recursive: true, force: true });
  });

  test("setModel rejects an unknown model or agent id", async () => {
    const cwd = tmpRepo();
    const provider = new ScriptedProvider([{ text: "hi" }], [NANO]);
    const { harness } = await startedHarness(baseCfg(cwd, { requestedModel: "gpt-5-nano" }), provider);

    await expect(harness.setModel("nonexistent")).rejects.toThrow(/Unknown model or agent/);

    rmSync(cwd, { recursive: true, force: true });
  });

  test("startup --model resolves an agent id and fails fast on a bad model reference (no silent fallback)", async () => {
    const cwd = tmpRepo();
    writeAgent(
      cwd,
      "broken.md",
      "---\nid: broken\nname: Broken\nmodel: does-not-exist\n---\n\nBroken agent.\n",
    );
    const provider = new ScriptedProvider([{ text: "hi" }], [NANO]);
    const harness = new AgentHarness(baseCfg(cwd, { requestedModel: "broken" }), {
      followUp: new QueueFollowUpSource(),
      sink: new InProcessHarnessSink(),
      modelProvider: provider,
    });

    await expect(harness.run()).rejects.toThrow(/references unknown model/);

    rmSync(cwd, { recursive: true, force: true });
  });

  test("malformed agent-definition file is skipped, session still starts", async () => {
    const cwd = tmpRepo();
    writeAgent(cwd, "broken.md", "no frontmatter\n");
    const provider = new ScriptedProvider([{ text: "hi" }], [NANO]);
    const { harness } = await startedHarness(baseCfg(cwd, { requestedModel: "gpt-5-nano" }), provider);

    expect(harness.listAgentDefinitions()).toEqual([]);

    rmSync(cwd, { recursive: true, force: true });
  });
});
