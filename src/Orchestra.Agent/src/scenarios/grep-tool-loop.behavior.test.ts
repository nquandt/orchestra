/**
 * @behavior agent/grep-tool-loop
 * Spec: spec/behaviors/agent/grep-tool-loop.md
 */
import { describe, expect, test } from "bun:test";
import { cp, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  buildTools,
  createSession,
  ScriptedProvider,
  TEST_MODEL,
  type AgentEvent,
} from "../index.js";
import { fixturePath } from "../../../../tests/behaviors/helpers.ts";

describe("behavior: agent/grep-tool-loop", () => {
  test("runs grep via scripted model and completes the turn", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "orca-grep-"));
    await cp(fixturePath("workspaces", "grep-sample", "sample.txt"), join(cwd, "sample.txt"));

    const provider = new ScriptedProvider([
      { toolCalls: [{ name: "grep", arguments: { pattern: "orchestra", path: "sample.txt" } }] },
      { text: "Found orchestra in sample.txt." },
    ]);

    const events: AgentEvent[] = [];
    const session = createSession({
      cwd,
      model: TEST_MODEL,
      client: provider,
      tools: buildTools(),
      maxSteps: 10,
    });
    session.subscribe((event) => {
      events.push(event);
    });

    await session.prompt("find orchestra in sample.txt");

    expect(events.some((e) => e.type === "tool_execution_start" && e.toolName === "grep")).toBe(true);
    expect(
      events.some((e) => e.type === "tool_execution_end" && e.result.includes("orchestra")),
    ).toBe(true);
    expect(events.some((e) => e.type === "agent_end" && !e.isError)).toBe(true);
    expect(provider.calls).toBe(2);
  });
});
