/**
 * @behavior harness/plan-mode
 * Spec: spec/openspecs/agent-modes.md
 *
 * These assert the REFUSAL, not the success (ADR-19: a control that never fires looks
 * identical to a control that is working). The load-bearing one is the last: a plan-mode
 * session that tries hard to write leaves the working tree byte-identical.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ScriptedProvider, TEST_MODEL, type ScriptStep } from "@orchestra/agent";
import { AgentHarness } from "../agent-harness.js";
import { InProcessHarnessSink } from "../adapters/in-process-sink.js";
import { QueueFollowUpSource } from "../follow-up-queue.js";
import { inProcessTurnExecutor } from "../in-process-executor.js";
import { formatPlanAsMarkdown } from "../plan-file.js";
import type { AgentMode, HarnessConfig, HarnessEvent } from "../types.js";

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "orca-plan-"));
  await writeFile(join(dir, "hello.txt"), "original contents\n", "utf8");
  await writeFile(join(dir, "notes.md"), "# notes\n", "utf8");
  return dir;
}

/** A content hash of every file in the tree — the only honest "unmodified" assertion. */
async function treeFingerprint(dir: string): Promise<string> {
  const entries = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile());
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const hash = createHash("sha256");
  for (const entry of entries) {
    hash.update(entry.name);
    hash.update(await readFile(join(dir, entry.name)));
  }
  return hash.digest("hex");
}

function config(cwd: string, agentMode: AgentMode): HarnessConfig {
  return {
    mode: "interactive",
    cwd,
    scratchDir: join(cwd, ".orchestra"),
    scriptScratchDir: join(cwd, ".orchestra", "scripts"),
    initialPrompt: "plan the work",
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

async function run(
  cwd: string,
  agentMode: AgentMode,
  script: ScriptStep[],
): Promise<HarnessEvent[]> {
  const sink = new InProcessHarnessSink();
  const harness = new AgentHarness(config(cwd, agentMode), {
    followUp: new QueueFollowUpSource(),
    sink,
    modelProvider: new ScriptedProvider(script),
    model: TEST_MODEL,
    createExecutor: inProcessTurnExecutor,
  });
  await harness.run();
  return sink.events;
}

describe("behavior: harness/plan-mode", () => {
  test("a plan-mode session announces its mode", async () => {
    const events = await run(await workspace(), "plan", [{ text: "thinking" }]);
    const changed = events.find((e) => e.type === "harness.mode_changed");
    expect(changed && changed.type === "harness.mode_changed" && changed.mode).toBe("plan");
  });

  test("agent mode stays silent — every existing session is unchanged", async () => {
    // A new event on every pre-existing session would be a behavior change dressed as
    // a feature. `agent` is today's behavior exactly.
    const events = await run(await workspace(), "agent", [{ text: "working" }]);
    expect(events.some((e) => e.type === "harness.mode_changed")).toBe(false);
  });

  test("a write attempt in plan mode returns a tool error", async () => {
    const events = await run(await workspace(), "plan", [
      { text: "I will just edit this", toolCalls: [{ name: "write", arguments: { path: "hello.txt", content: "clobbered" } }] },
      { text: "Refused, planning instead." },
    ]);
    const end = events.find((e) => e.type === "tool_execution_end");
    expect(end && end.type === "tool_execution_end" && end.isError).toBe(true);
    expect(end && end.type === "tool_execution_end" && end.result).toContain("unknown tool");
  });

  test("the plan tool publishes a harness.plan carrying the whole list", async () => {
    const entries = [
      { content: "Read the harness", priority: "high", status: "completed" },
      { content: "Write the adapter", priority: "high", status: "in_progress" },
    ];
    const events = await run(await workspace(), "plan", [
      { text: "Here is the plan.", toolCalls: [{ name: "plan", arguments: { entries } }] },
      { text: "Done planning." },
    ]);
    const plan = events.find((e) => e.type === "harness.plan");
    expect(plan && plan.type === "harness.plan" && plan.entries).toEqual(entries as never);
  });

  test("publishing a plan also writes plan.md to the scratch dir", async () => {
    const cwd = await workspace();
    const entries = [
      { content: "Read the harness", priority: "high", status: "completed" },
      { content: "Write the adapter", priority: "high", status: "pending" },
    ];
    await run(cwd, "plan", [
      { text: "Here is the plan.", toolCalls: [{ name: "plan", arguments: { entries } }] },
      { text: "Done planning." },
    ]);

    const written = await readFile(join(cwd, ".orchestra", "plan.md"), "utf8");
    expect(written).toBe(formatPlanAsMarkdown(entries as never));
  });

  test("a later plan replaces the earlier one in full", async () => {
    const events = await run(await workspace(), "plan", [
      { text: "v1", toolCalls: [{ name: "plan", arguments: { entries: [{ content: "a", priority: "low", status: "pending" }] } }] },
      { text: "v2", toolCalls: [{ name: "plan", arguments: { entries: [{ content: "a", priority: "low", status: "completed" }, { content: "b", priority: "high", status: "pending" }] } }] },
      { text: "done" },
    ]);
    const plans = events.filter((e) => e.type === "harness.plan");
    expect(plans).toHaveLength(2);
    const last = plans[1];
    // Full replacement, not a delta: the second event carries both entries.
    expect(last.type === "harness.plan" && last.entries).toHaveLength(2);
  });

  test("a plan-mode session leaves the working tree byte-identical", async () => {
    // The one that matters. The script tries every ordinary path to modifying the repo.
    const cwd = await workspace();
    const before = await treeFingerprint(cwd);

    await run(cwd, "plan", [
      { text: "write", toolCalls: [{ name: "write", arguments: { path: "hello.txt", content: "clobbered" } }] },
      { text: "edit", toolCalls: [{ name: "edit", arguments: { path: "hello.txt", old_string: "original", new_string: "changed" } }] },
      { text: "commit", toolCalls: [{ name: "git_commit", arguments: { message: "nope" } }] },
      { text: "redirect", toolCalls: [{ name: "bash", arguments: { command: "echo clobbered > hello.txt" } }] },
      { text: "append", toolCalls: [{ name: "bash", arguments: { command: "echo more >> notes.md" } }] },
      { text: "delete", toolCalls: [{ name: "bash", arguments: { command: "rm notes.md" } }] },
      { text: "I could not modify anything, so here is a plan instead." },
    ]);

    expect(await treeFingerprint(cwd)).toBe(before);
    expect(await readFile(join(cwd, "hello.txt"), "utf8")).toBe("original contents\n");
  });

  test("ask mode also refuses to write, and has no plan tool", async () => {
    const cwd = await workspace();
    const before = await treeFingerprint(cwd);
    const events = await run(cwd, "ask", [
      { text: "write", toolCalls: [{ name: "write", arguments: { path: "hello.txt", content: "x" } }] },
      { text: "plan", toolCalls: [{ name: "plan", arguments: { entries: [{ content: "x" }] } }] },
      { text: "Answering in prose instead." },
    ]);
    expect(await treeFingerprint(cwd)).toBe(before);
    expect(events.some((e) => e.type === "harness.plan")).toBe(false);
    const errors = events.filter((e) => e.type === "tool_execution_end" && e.isError);
    expect(errors).toHaveLength(2);
  });

  test("a switch is announced exactly once, even when the agent echoes it back", async () => {
    // Found driving a real orca-acp session: `session/set_mode` is answered with a
    // `current_mode_update`, so a switch we initiated comes back to us and was emitted
    // twice. The transcript showed the same mode change two lines running.
    const cwd = await workspace();
    const sink = new InProcessHarnessSink();
    const harness = new AgentHarness(config(cwd, "agent"), {
      followUp: new QueueFollowUpSource(),
      sink,
      modelProvider: new ScriptedProvider([{ text: "one" }, { text: "two" }]),
      model: TEST_MODEL,
      createExecutor: inProcessTurnExecutor,
    });

    const run = harness.run();
    await new Promise((r) => setTimeout(r, 30));
    await harness.setMode("plan");
    // The echo: an ACP agent answering session/set_mode reports the mode it is now in,
    // which arrives as a second setMode for the mode we are already in.
    await harness.setMode("plan");
    await run;

    const changes = sink.events.filter((e) => e.type === "harness.mode_changed");
    expect(changes).toHaveLength(1);
  });

  test("switching mode mid-session keeps history and re-arms the tools", async () => {
    const cwd = await workspace();
    const sink = new InProcessHarnessSink();
    const harness = new AgentHarness(config(cwd, "plan"), {
      followUp: new QueueFollowUpSource(),
      sink,
      modelProvider: new ScriptedProvider([{ text: "planning" }, { text: "building" }]),
      model: TEST_MODEL,
      createExecutor: inProcessTurnExecutor,
    });
    const run = harness.run();
    await new Promise((r) => setTimeout(r, 30));
    await harness.setMode("agent");
    await run;

    expect(harness.agentMode).toBe("agent");
    const changes = sink.events.filter((e) => e.type === "harness.mode_changed");
    // One for the non-default start, one for the switch.
    expect(changes.map((e) => (e.type === "harness.mode_changed" ? e.mode : ""))).toEqual([
      "plan",
      "agent",
    ]);
  });
});
