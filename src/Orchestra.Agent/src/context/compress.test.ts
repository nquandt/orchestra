import { describe, expect, test } from "bun:test";
import type { Message } from "../types.js";
import { maybeCompressHistory, needsCompression } from "./compress.js";
import type { SessionMemory } from "./types.js";

const model = { id: "gpt-test", name: "gpt-test", publisher: "OpenAI", contextWindow: 128000, maxTokens: 4096 };
const noTools: never[] = [];

function makeHistory(count: number): Message[] {
  const history: Message[] = [{ role: "user", content: "start" }];
  for (let i = 0; i < count; i++) {
    history.push({
      role: "assistant",
      content: [{ type: "toolCall", id: `call-${i}`, name: "read", arguments: {} }],
      stopReason: "toolUse",
    });
    history.push({ role: "toolResult", toolCallId: `call-${i}`, content: `file-${i}`, isError: false });
  }
  return history;
}

const baseMemory: SessionMemory = {
  summary: "Goal:\n",
  sessionUserPrompt: "start",
  turnUserPrompt: "start",
  turnAnchorIndex: 0,
  lastFoldedMessageCount: 1,
};

describe("maybeCompressHistory", () => {
  test("skips when history is below threshold", async () => {
    const events: string[] = [];
    const result = await maybeCompressHistory(
      {
        history: makeHistory(10),
        memory: baseMemory,
        client: { streamTurn: async () => { throw new Error("should not call"); } } as never,
        model,
        systemPrompt: "",
        tools: noTools,
      },
      async (event) => {
        events.push(event.type);
      },
    );
    expect(result).toBeNull();
    expect(events).toEqual([]);
  });

  test("folds only new droppable messages once per growth", async () => {
    const events: string[] = [];
    let summarizeCalls = 0;
    const smallWindowModel = { ...model, contextWindow: 12_000, maxTokens: 1024 };
    const history = makeHistory(30).map((m) =>
      m.role === "toolResult" ? { ...m, content: "x".repeat(4000) } : m,
    );

    const client = {
      streamTurn: async () => {
        summarizeCalls++;
        return {
          role: "assistant" as const,
          content: [{ type: "text" as const, text: "updated summary" }],
          stopReason: "stop" as const,
        };
      },
    };

    const first = await maybeCompressHistory(
      { history, memory: baseMemory, client: client as never, model: smallWindowModel, systemPrompt: "", tools: noTools },
      async (event) => {
        events.push(event.type);
      },
    );
    expect(first?.lastFoldedMessageCount).toBeGreaterThan(1);
    expect(first?.sessionUserPrompt).toBe("start");
    expect(summarizeCalls).toBe(1);

    const second = await maybeCompressHistory(
      { history, memory: first!, client: client as never, model: smallWindowModel, systemPrompt: "", tools: noTools },
      async (event) => {
        events.push(event.type);
      },
    );
    expect(second).toBeNull();
    expect(summarizeCalls).toBe(1);
  });

  test("compresses on token pressure before message-count threshold", async () => {
    const history: Message[] = [
      { role: "user", content: "start" },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "big", name: "read", arguments: {} }],
        stopReason: "toolUse",
      },
      { role: "toolResult", toolCallId: "big", content: "x".repeat(80_000), isError: false },
      { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" },
    ];

    const smallWindowModel = { ...model, contextWindow: 8000, maxTokens: 1024 };
    const state = {
      history,
      memory: baseMemory,
      client: { streamTurn: async () => ({ role: "assistant" as const, content: [{ type: "text" as const, text: "summary" }], stopReason: "stop" as const }) } as never,
      model: smallWindowModel,
      systemPrompt: "",
      tools: noTools,
    };

    expect(needsCompression(state)).toBe(true);

    const result = await maybeCompressHistory(state, async () => {});
    expect(result?.lastFoldedMessageCount).toBeGreaterThan(1);
  });

  test("does not re-compress until enough new messages accumulate", async () => {
    const memory: SessionMemory = {
      summary: "Goal:\n",
      turnUserPrompt: "start",
      turnAnchorIndex: 0,
      lastFoldedMessageCount: 21,
      historyLengthAtLastCompress: 45,
    };
    const history = makeHistory(22);

    const result = await maybeCompressHistory(
      {
        history,
        memory,
        client: { streamTurn: async () => { throw new Error("should not call"); } } as never,
        model,
        systemPrompt: "",
        tools: noTools,
      },
      async () => {},
    );
    expect(result).toBeNull();
  });
});
