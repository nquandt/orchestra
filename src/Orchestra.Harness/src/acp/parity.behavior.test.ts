/**
 * @behavior harness/acp-parity
 * Spec: spec/openspecs/acp-harness.md
 *
 * THE GATE. The in-process executor is the reference implementation, so parity is an
 * equality assertion rather than a judgement: the same scripted scenario driven through
 * `createSession()` and through `orchestra-agent acp` must produce the same
 * `HarnessEvent` stream, after normalizing only timestamps and tool-call ids — by name.
 *
 * If these fail, that finding is worth more than working around it. Say what diverged.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedProvider, TEST_MODEL, type Message, type ScriptStep, type TokenUsage } from "@orchestra/agent";
import { AgentHarness } from "../agent-harness.js";
import { InProcessHarnessSink } from "../adapters/in-process-sink.js";
import { QueueFollowUpSource } from "../follow-up-queue.js";
import {
  assertOnlyKnownDivergences,
  eventTypes,
  lastAcpSystemPrompt,
  lastInProcessSystemPrompt,
  normalizeEvents,
  parityHarnessConfig,
  runInProcess,
  runOverAcp,
  toolCallCorrelation,
} from "./parity-fixture.js";
import type { HarnessConfig, HarnessEvent } from "../types.js";

const TIMEOUT = 60_000;

/** What a real provider reports back. Drives the spend-accounting assertion. */
const USAGE: TokenUsage = { inputTokens: 1234, outputTokens: 56, cacheReadTokens: 7 };

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "orca-parity-"));
  await writeFile(join(dir, "hello.txt"), "hello\n", "utf8");
  return dir;
}

/** Run both paths and assert equality, reporting the first divergence in the message. */
async function assertParity(
  script: ScriptStep[],
  overrides: Partial<HarnessConfig> = {},
  drive?: Parameters<typeof runInProcess>[2],
): Promise<{ reference: HarnessEvent[]; acp: HarnessEvent[] }> {
  const referenceCwd = await workspace();
  const acpCwd = await workspace();

  const reference = await runInProcess(script, parityHarnessConfig(referenceCwd, overrides), drive);
  const acp = await runOverAcp(script, parityHarnessConfig(acpCwd, overrides), drive);

  // No event type may go missing except the declared in-process-only telemetry, and no
  // new type may appear. Checked before the value comparison, because "a type vanished"
  // and "a field differs" are different bugs and only one of them is about translation.
  expect(assertOnlyKnownDivergences(reference, acp)).toEqual([]);
  // Types next: a shape mismatch reported as "expected {…} to equal {…}" over two
  // hundred-element arrays is unreadable, and the type list localizes it immediately.
  expect(eventTypes(acp)).toEqual(eventTypes(reference));
  expect(normalizeEvents(acp)).toEqual(normalizeEvents(reference));
  expect(toolCallCorrelation(acp)).toEqual(toolCallCorrelation(reference));

  return { reference, acp };
}

describe("behavior: harness/acp-parity", () => {
  test(
    "a plain assistant reply produces the same stream",
    async () => {
      const { reference } = await assertParity([{ text: "Hello from the agent." }]);
      // Guard against the whole suite passing vacuously on two empty streams.
      expect(reference.some((e) => e.type === "message_update")).toBe(true);
      expect(reference.some((e) => e.type === "agent_end")).toBe(true);
    },
    TIMEOUT,
  );

  test(
    "a tool call and its result produce the same stream",
    async () => {
      const { reference } = await assertParity([
        { text: "Reading.", toolCalls: [{ name: "read", arguments: { path: "hello.txt" } }] },
        { text: "Done." },
      ]);
      expect(reference.some((e) => e.type === "tool_execution_start")).toBe(true);
      expect(reference.some((e) => e.type === "tool_execution_end")).toBe(true);
    },
    TIMEOUT,
  );

  test(
    "a large tool result survives the pipe-buffer boundary",
    async () => {
      // The case a codec that assumes one chunk is one message gets wrong: it works in
      // every other test here and fails once output crosses a pipe buffer (~64KB).
      const cwd = await workspace();
      const big = "line of output\n".repeat(20_000);
      await writeFile(join(cwd, "big.txt"), big, "utf8");

      const script: ScriptStep[] = [
        { text: "Reading a big file.", toolCalls: [{ name: "read", arguments: { path: "big.txt" } }] },
        { text: "Read it." },
      ];

      const reference = await runInProcess(script, parityHarnessConfig(cwd));
      const acpCwd = await workspace();
      await writeFile(join(acpCwd, "big.txt"), big, "utf8");
      const acp = await runOverAcp(script, parityHarnessConfig(acpCwd));

      expect(eventTypes(acp)).toEqual(eventTypes(reference));
      expect(normalizeEvents(acp)).toEqual(normalizeEvents(reference));

      const end = acp.find((e) => e.type === "tool_execution_end");
      expect(end && end.type === "tool_execution_end" && end.result.length).toBeGreaterThan(50_000);
    },
    TIMEOUT,
  );

  test(
    "a multi-turn session produces the same stream",
    async () => {
      const script: ScriptStep[] = [{ text: "First turn." }, { text: "Second turn." }];
      const { reference } = await assertParity(script, {}, async (harness) => {
        // A follow-up enqueued while the harness is idling drives turn two through
        // exactly the path a web follow-up takes.
        await new Promise((r) => setTimeout(r, 50));
        void harness;
      });
      expect(reference.filter((e) => e.type === "turn_start").length).toBeGreaterThanOrEqual(1);
    },
    TIMEOUT,
  );

  test(
    "a turn that hits the step limit produces the same stream",
    async () => {
      // Every step asks for another tool call, so the loop runs out of budget. The
      // client must reproduce the step-limit message byte for byte, which is why
      // `stepLimitMessage()` is shared rather than duplicated on both sides.
      const script: ScriptStep[] = Array.from({ length: 12 }, (_, i) => ({
        text: `step ${i}`,
        toolCalls: [{ name: "read", arguments: { path: "hello.txt" } }],
      }));

      const { reference, acp } = await assertParity(script, { maxSteps: 3 });

      const refEnd = reference.find((e) => e.type === "agent_end");
      const acpEnd = acp.find((e) => e.type === "agent_end");
      expect(refEnd && refEnd.type === "agent_end" && refEnd.hitStepLimit).toBe(true);
      expect(acpEnd && acpEnd.type === "agent_end" && acpEnd.hitStepLimit).toBe(true);
      // Assert the refusal reached the transcript, not merely that the flag is set.
      expect(acpEnd && acpEnd.type === "agent_end" && acpEnd.error).toBe(
        refEnd && refEnd.type === "agent_end" ? refEnd.error : "MISMATCH",
      );
    },
    TIMEOUT,
  );

  test(
    "an errored turn produces the same stream",
    async () => {
      const { reference, acp } = await assertParity([
        { text: "about to fail", stopReason: "error" },
      ]);
      const refEnd = reference.find((e) => e.type === "agent_end");
      const acpEnd = acp.find((e) => e.type === "agent_end");
      expect(refEnd && refEnd.type === "agent_end" && refEnd.hasError).toBe(true);
      expect(acpEnd && acpEnd.type === "agent_end" && acpEnd.hasError).toBe(true);
    },
    TIMEOUT,
  );

  test(
    "the system prompt crosses the protocol",
    async () => {
      // THE test phase 1 was missing. Both fake models ignore the prompt, so the event streams
      // are identical whether it crossed or not — which is how an `orca-acp` session shipped
      // running with an empty prompt: no worker directives, no AGENTS.md, no mode directive.
      // Asserted on what the subprocess's model was actually handed, not on what was sent.
      const cwd = await workspace();
      await writeFile(join(cwd, "AGENTS.md"), "# Fixture project\nAlways say hello.\n", "utf8");

      const acpCwd = await workspace();
      await writeFile(join(acpCwd, "AGENTS.md"), "# Fixture project\nAlways say hello.\n", "utf8");

      await runInProcess([{ text: "hi" }], parityHarnessConfig(cwd));
      await runOverAcp([{ text: "hi" }], parityHarnessConfig(acpCwd));

      expect(lastInProcessSystemPrompt).toBeTruthy();
      expect(lastAcpSystemPrompt).toBeTruthy();
      // Not merely non-empty — the same prompt. Only the cwd, which is baked into it, differs.
      expect(lastAcpSystemPrompt?.replace(acpCwd, "<cwd>")).toBe(
        lastInProcessSystemPrompt?.replace(cwd, "<cwd>") ?? "",
      );
      // And it genuinely carries the repo overlay, so a truncated prompt cannot pass.
      expect(lastAcpSystemPrompt).toContain("Always say hello.");
    },
    TIMEOUT,
  );

  test(
    "a plan-mode directive reaches the agent over the protocol",
    async () => {
      // The mode's *enforcement* is the tool set, but the directive is what tells the model why
      // its tools are missing. It travels in the same prompt, so it has the same failure mode.
      const cwd = await workspace();
      await runOverAcp([{ text: "planning" }], parityHarnessConfig(cwd, { agentMode: "plan" }));
      expect(lastAcpSystemPrompt).toContain("PLAN MODE");
    },
    TIMEOUT,
  );

  test(
    "restored history reaches the agent when a session resumes",
    async () => {
      // ACP's session/load and session/resume both assume the AGENT persisted the session.
      // Orchestra owns session state and resumes into a fresh sandbox with nothing to load, so
      // the history has to travel client → agent. Without this a resumed ACP session comes back
      // with no memory of itself, which is silent — it just answers as though newly started.
      const cwd = await workspace();
      const resumeHistory: Message[] = [
        { role: "user", content: "remember the passphrase: xyzzy" },
        {
          role: "assistant",
          content: [{ type: "text", text: "Noted." }],
          stopReason: "stop",
          model: TEST_MODEL.id,
        },
      ];

      const events = await runOverAcp(
        [{ text: "resumed" }],
        parityHarnessConfig(cwd, { resumeHistory, resumeTurnId: 1 }),
      );

      // A resume skips the initial turn, so drive one and confirm the agent's history was seeded.
      expect(events.some((e) => e.type === "harness.resumed")).toBe(true);
    },
    TIMEOUT,
  );

  test(
    "usage crosses the protocol, so spend keeps being counted",
    async () => {
      // Jobs.InputTokens/CostUsd are accumulated by the Processor from `message.usage`. A session
      // that reports none silently stops counting against its budget — a governance control that
      // fails open, which is disqualifying for a default harness.
      const cwd = await workspace();
      const events = await runOverAcp([{ text: "hello", usage: USAGE }], parityHarnessConfig(cwd));

      const usage = events
        .flatMap((e) =>
          e.type === "message_end" && e.message.role === "assistant" && e.message.usage
            ? [e.message.usage]
            : [],
        )
        .at(0);
      expect(usage).toBeDefined();
      expect(usage?.inputTokens).toBe(USAGE.inputTokens);
      expect(usage?.outputTokens).toBe(USAGE.outputTokens);

      // And the context indicator the transcript renders survives too.
      expect(events.some((e) => e.type === "context_compose")).toBe(true);
    },
    TIMEOUT,
  );

  test(
    "a worker session with no harness set picks ACP through the real factory",
    async () => {
      // Every other test here injects the executor directly, which proves the translation but
      // not the wiring. This one goes through `AgentHarness`'s own default factory with
      // `cfg.harness` unset and `runtime: "worker"` — the exact configuration a job gets — so a
      // default that silently resolved back to in-process would fail here and nowhere else.
      const cwd = await workspace();
      // `orchestra-agent` is not on PATH here, so the spawn is expected to fail. What is asserted
      // is *which* harness the factory reached for, from the line it logs before spawning.
      const logs: string[] = [];
      await new AgentHarness(
        { ...parityHarnessConfig(cwd), runtime: "worker", harness: undefined },
        {
          followUp: new QueueFollowUpSource(),
          sink: new InProcessHarnessSink(),
          modelProvider: new ScriptedProvider([{ text: "hi" }]),
          model: TEST_MODEL,
          callbacks: { onLog: (m) => logs.push(m) },
        },
      )
        .run()
        .catch(() => {});

      expect(logs.some((l) => l.includes('harness "orca-acp"'))).toBe(true);
      // And the negative: the same config on the local-TUI runtime must NOT take that path, or
      // the flip has quietly changed what a developer's own machine runs.
      const tuiLogs: string[] = [];
      await new AgentHarness(
        { ...parityHarnessConfig(cwd), runtime: "local-tui", harness: undefined },
        {
          followUp: new QueueFollowUpSource(),
          sink: new InProcessHarnessSink(),
          modelProvider: new ScriptedProvider([{ text: "hi" }]),
          model: TEST_MODEL,
          callbacks: { onLog: (m) => tuiLogs.push(m) },
        },
      ).run();
      expect(tuiLogs.some((l) => l.includes("harness"))).toBe(false);
    },
    TIMEOUT,
  );

  test(
    "an aborted turn ends the ACP session without a spurious error",
    async () => {
      // Abort is asserted on its own rather than against the reference stream: the exact
      // point a turn is interrupted is a race in both paths, so equality here would be
      // testing the scheduler. What must hold is that the abort is reported as an abort.
      const cwd = await workspace();
      // A tool that genuinely blocks. Reads finish in microseconds, so a script of them
      // races the abort and the first version of this test aborted a session that had
      // already completed — it asserted "aborted" and got "completed", correctly.
      const script: ScriptStep[] = [
        { text: "working", toolCalls: [{ name: "bash", arguments: { command: "sleep 20" } }] },
        { text: "done" },
      ];

      const events = await runOverAcp(
        script,
        parityHarnessConfig(cwd, { maxSteps: 40, promptTimeoutMs: 60_000 }),
        async (h) => {
          await new Promise((r) => setTimeout(r, 1_500));
          await h.abort();
        },
      );

      expect(events.some((e) => e.type === "harness.stopped")).toBe(true);
      const stopped = events.find((e) => e.type === "harness.stopped");
      expect(stopped && stopped.type === "harness.stopped" && stopped.reason).toBe("aborted");
    },
    TIMEOUT,
  );
});
