import { describe, expect, test } from "bun:test";
import { AcpServer } from "./server.js";
import { ACP_METHODS } from "./protocol.js";
import { ScriptedProvider } from "../provider/scripted-provider.js";
import { TEST_MODEL } from "../provider/test-model.js";
import { isResponse, type JsonRpcMessage, type JsonRpcResponse } from "./codec.js";
import { writeOrchestraMeta } from "./protocol.js";
import type { Message } from "../types.js";

/** Drives an AcpServer in-process and collects the frames it writes back. */
function makeHarness(provider: ScriptedProvider, systemPrompt?: string) {
  const frames: JsonRpcMessage[] = [];
  const server = new AcpServer({
    write: (frame) => frames.push(JSON.parse(frame)),
    log: () => {},
    provider,
    model: TEST_MODEL,
    defaultCwd: process.cwd(),
    systemPrompt,
  });
  let nextId = 1;
  async function send(method: string, params?: unknown): Promise<JsonRpcResponse> {
    const id = nextId++;
    await server.handle({ jsonrpc: "2.0", id, method, params } as JsonRpcMessage);
    const reply = frames.find((f) => isResponse(f) && f.id === id);
    if (!reply || !isResponse(reply)) throw new Error(`no reply for ${method}`);
    return reply;
  }
  return { server, send };
}

/** Text of every plain (non tool-call) user turn in a message list, in order. */
function userTexts(messages: readonly Message[]): string[] {
  return messages.filter((m): m is Message & { role: "user" } => m.role === "user").map((m) => m.content);
}

describe("AcpServer mode switches tell the model what changed", () => {
  test("a mode switch reaches the model as a history note, not a system-prompt rewrite", async () => {
    const provider = new ScriptedProvider([
      { text: "ok", stopReason: "stop" },
      { text: "ok", stopReason: "stop" },
    ]);
    const { send } = makeHarness(provider);

    await send(ACP_METHODS.initialize);
    const created = await send(ACP_METHODS.sessionNew, { cwd: process.cwd() });
    const sessionId = (created.result as { sessionId: string }).sessionId;

    // Fresh session starts in agent mode with no note baked in — "agent" is today's
    // unchanged default, and baking one in here would make this system prompt diverge
    // from the in-process executor's (asserted byte-identical by
    // acp/parity.behavior.test.ts's "the system prompt crosses the protocol").
    await send(ACP_METHODS.sessionPrompt, { sessionId, prompt: [{ type: "text", text: "hi" }] });
    expect(provider.lastSystemPrompt).toBe("");
    const systemPromptAfterFirstTurn = provider.lastSystemPrompt;

    await send(ACP_METHODS.sessionSetMode, { sessionId, modeId: "plan" });
    await send(ACP_METHODS.sessionPrompt, { sessionId, prompt: [{ type: "text", text: "plan it" }] });

    // The system prompt must not change on a mid-conversation mode switch — a system
    // prompt edit sits at the head of the request and would invalidate every cached
    // token in the conversation so far. It stays byte-identical to what was cached.
    expect(provider.lastSystemPrompt).toBe(systemPromptAfterFirstTurn);

    // Regression pin for the 3bfc session: without a note landing *somewhere* in what
    // the model sees, it has no signal that a previous mode's restrictions no longer
    // hold, or that going into plan mode it should publish a plan via the `plan` tool
    // rather than write one as prose. It arrives as an appended history entry instead.
    const notes = userTexts(provider.lastMessages);
    expect(notes.some((t) => t.includes('Mode is now "plan"'))).toBe(true);
    expect(notes.some((t) => t.includes("call the `plan` tool"))).toBe(true);
  });

  test("a configured base system prompt survives mode switches unchanged", async () => {
    const provider = new ScriptedProvider([
      { text: "ok", stopReason: "stop" },
      { text: "ok", stopReason: "stop" },
    ]);
    const { send } = makeHarness(provider, "Base directive: always run tests before declaring victory.");

    await send(ACP_METHODS.initialize);
    const created = await send(ACP_METHODS.sessionNew, { cwd: process.cwd() });
    const sessionId = (created.result as { sessionId: string }).sessionId;

    await send(ACP_METHODS.sessionPrompt, { sessionId, prompt: [{ type: "text", text: "hi" }] });
    const systemPromptAfterFirstTurn = provider.lastSystemPrompt;
    expect(systemPromptAfterFirstTurn).toContain("Base directive: always run tests");

    await send(ACP_METHODS.sessionSetMode, { sessionId, modeId: "ask" });
    await send(ACP_METHODS.sessionPrompt, { sessionId, prompt: [{ type: "text", text: "hi again" }] });

    expect(provider.lastSystemPrompt).toBe(systemPromptAfterFirstTurn);
    const notes = userTexts(provider.lastMessages);
    expect(notes.some((t) => t.includes('Mode is now "ask"'))).toBe(true);
  });
});

describe("AcpServer resetContext (\"Build\" fresh context)", () => {
  test("session/prompt with _meta.resetContext resets before the turn runs", async () => {
    const provider = new ScriptedProvider([
      { text: "investigating", stopReason: "stop" },
      { text: "still investigating", stopReason: "stop" },
      { text: "building", stopReason: "stop" },
    ]);
    const { send } = makeHarness(provider);

    await send(ACP_METHODS.initialize);
    const created = await send(ACP_METHODS.sessionNew, { cwd: process.cwd() });
    const sessionId = (created.result as { sessionId: string }).sessionId;

    await send(ACP_METHODS.sessionPrompt, { sessionId, prompt: [{ type: "text", text: "look into the bug" }] });
    await send(ACP_METHODS.sessionPrompt, { sessionId, prompt: [{ type: "text", text: "what did you find" }] });

    await send(ACP_METHODS.sessionPrompt, {
      sessionId,
      prompt: [{ type: "text", text: "Execute the following plan:\n\n1. Fix it" }],
      _meta: writeOrchestraMeta({ resetContext: true }),
    });

    // Only the plan-turn message reached the model — none of the earlier investigation.
    expect(provider.lastMessages).toEqual([
      { role: "user", content: "Execute the following plan:\n\n1. Fix it" },
    ]);
  });

  test("without the flag, a normal follow-up keeps full history", async () => {
    const provider = new ScriptedProvider([
      { text: "investigating", stopReason: "stop" },
      { text: "building", stopReason: "stop" },
    ]);
    const { send } = makeHarness(provider);

    await send(ACP_METHODS.initialize);
    const created = await send(ACP_METHODS.sessionNew, { cwd: process.cwd() });
    const sessionId = (created.result as { sessionId: string }).sessionId;

    await send(ACP_METHODS.sessionPrompt, { sessionId, prompt: [{ type: "text", text: "look into the bug" }] });
    await send(ACP_METHODS.sessionPrompt, { sessionId, prompt: [{ type: "text", text: "now fix it" }] });

    const texts = userTexts(provider.lastMessages);
    expect(texts).toContain("look into the bug");
    expect(texts).toContain("now fix it");
  });
});

describe("AcpServer background bash registry", () => {
  test("a background process started before session/set_mode is still pollable after it", async () => {
    // Turn 2's shell_id is filled in once the real (dynamically-generated) id is known —
    // extracted from the toolResult ScriptedProvider already saw by the end of turn 1.
    const script = [
      { toolCalls: [{ name: "bash", arguments: { command: "echo one; sleep 5; echo two", run_in_background: true } }] },
      { text: "started", stopReason: "stop" as const },
      { toolCalls: [{ name: "bash_output", arguments: { shell_id: "" } }] },
      { text: "checked", stopReason: "stop" as const },
    ];
    const provider = new ScriptedProvider(script);
    const { send } = makeHarness(provider);

    await send(ACP_METHODS.initialize);
    const created = await send(ACP_METHODS.sessionNew, { cwd: process.cwd() });
    const sessionId = (created.result as { sessionId: string }).sessionId;

    await send(ACP_METHODS.sessionPrompt, { sessionId, prompt: [{ type: "text", text: "start it" }] });

    const startedResult = provider.lastMessages.find(
      (m): m is Message & { role: "toolResult" } => m.role === "toolResult" && m.content.includes("Started in background"),
    );
    const id = startedResult?.content.match(/as (\S+)\./)?.[1];
    expect(id).toBeTruthy();

    await new Promise((r) => setTimeout(r, 100));
    await send(ACP_METHODS.sessionSetMode, { sessionId, modeId: "plan" });
    await send(ACP_METHODS.sessionSetMode, { sessionId, modeId: "agent" });

    (script[2]!.toolCalls![0]!.arguments as { shell_id: string }).shell_id = id!;
    await send(ACP_METHODS.sessionPrompt, { sessionId, prompt: [{ type: "text", text: "check on it" }] });

    const pollResult = provider.lastMessages.find(
      (m): m is Message & { role: "toolResult" } => m.role === "toolResult" && m.content.startsWith("status:"),
    );
    expect(pollResult?.content).toContain("status: running");
    expect(pollResult?.content).toContain("one");
  });

  test(
    "session/cancel kills a still-running background process",
    async () => {
      const script = [
        { toolCalls: [{ name: "bash", arguments: { command: "echo started; sleep 5 & wait", run_in_background: true } }] },
        { text: "started", stopReason: "stop" as const },
        { toolCalls: [{ name: "bash_output", arguments: { shell_id: "" } }] },
        { text: "checked", stopReason: "stop" as const },
      ];
      const provider = new ScriptedProvider(script);
      const { server, send } = makeHarness(provider);

      await send(ACP_METHODS.initialize);
      const created = await send(ACP_METHODS.sessionNew, { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;

      await send(ACP_METHODS.sessionPrompt, { sessionId, prompt: [{ type: "text", text: "start it" }] });
      const startedResult = provider.lastMessages.find(
        (m): m is Message & { role: "toolResult" } => m.role === "toolResult" && m.content.includes("Started in background"),
      );
      const id = startedResult?.content.match(/as (\S+)\./)?.[1];
      expect(id).toBeTruthy();

      await server.handle({ jsonrpc: "2.0", method: ACP_METHODS.sessionCancel, params: { sessionId } });

      (script[2]!.toolCalls![0]!.arguments as { shell_id: string }).shell_id = id!;
      await send(ACP_METHODS.sessionPrompt, { sessionId, prompt: [{ type: "text", text: "check on it" }] });

      const pollResult = provider.lastMessages.find(
        (m): m is Message & { role: "toolResult" } => m.role === "toolResult" && m.content.startsWith("status:"),
      );
      expect(pollResult?.content).toContain("status: killed");
    },
    5000,
  );
});
