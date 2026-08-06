import { describe, expect, test } from "bun:test";
import type { Message } from "../types.js";
import { composeContext, formatProgressMessage, PROGRESS_CONTINUE_FOOTER, PROGRESS_SO_FAR_HEADER, SESSION_GOAL_HEADER, TURN_STEER_HEADER } from "./compose.js";

const model = { id: "gpt-test", name: "gpt-test", publisher: "OpenAI", contextWindow: 128000, maxTokens: 4096 };
/** Tight window forces tool-round trimming in compose tests. */
const trimModel = { id: "gpt-trim", name: "gpt-trim", publisher: "OpenAI", contextWindow: 2000, maxTokens: 128 };

describe("composeContext", () => {
  test("keeps all tool results from a parallel tool-call round", () => {
    const history: Message[] = [
      { role: "user", content: "find files" },
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "call-1", name: "glob", arguments: { pattern: "a" } },
          { type: "toolCall", id: "call-2", name: "glob", arguments: { pattern: "b" } },
          { type: "toolCall", id: "call-3", name: "glob", arguments: { pattern: "c" } },
        ],
        stopReason: "toolUse",
      },
      { role: "toolResult", toolCallId: "call-1", content: "a.txt", isError: false },
      { role: "toolResult", toolCallId: "call-2", content: "b.txt", isError: false },
      { role: "toolResult", toolCallId: "call-3", content: "c.txt", isError: false },
    ];

    const { composedMessages } = composeContext({
      systemPrompt: "",
      memory: { summary: "" },
      history,
      model,
    });

    const toolResults = composedMessages.filter((m) => m.role === "toolResult");
    expect(toolResults).toHaveLength(3);
    expect(toolResults.map((m) => (m.role === "toolResult" ? m.toolCallId : ""))).toEqual([
      "call-1",
      "call-2",
      "call-3",
    ]);
  });

  test("drops older tool rounds but keeps complete newer rounds", () => {
    const history: Message[] = [
      { role: "user", content: "first" },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "old-1", name: "glob", arguments: {} }],
        stopReason: "toolUse",
      },
      { role: "toolResult", toolCallId: "old-1", content: "old", isError: false },
      { role: "user", content: "second" },
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "new-1", name: "glob", arguments: {} },
          { type: "toolCall", id: "new-2", name: "glob", arguments: {} },
        ],
        stopReason: "toolUse",
      },
      { role: "toolResult", toolCallId: "new-1", content: "n1", isError: false },
      { role: "toolResult", toolCallId: "new-2", content: "n2", isError: false },
    ];

    const { composedMessages } = composeContext({
      systemPrompt: "",
      memory: { summary: "" },
      history,
      model: trimModel,
      options: { recentToolResultsMax: 1 },
    });

    const toolResults = composedMessages.filter((m) => m.role === "toolResult");
    expect(toolResults).toHaveLength(2);
    expect(toolResults.map((m) => (m.role === "toolResult" ? m.toolCallId : ""))).toEqual(["new-1", "new-2"]);
    expect(composedMessages.some((m) => m.role === "toolResult" && m.toolCallId === "old-1")).toBe(false);
    expect(composedMessages.some((m) => assistantToolCallCount(m) > 0 && toolCallIds(m).includes("old-1"))).toBe(false);
  });

  test("drops earlier in-turn tool round when only one round is kept", () => {
    const history: Message[] = [
      { role: "user", content: "implement slash command handling" },
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "glob-1", name: "glob", arguments: { pattern: "a" } },
          { type: "toolCall", id: "glob-2", name: "glob", arguments: { pattern: "b" } },
          { type: "toolCall", id: "glob-3", name: "glob", arguments: { pattern: "c" } },
          { type: "toolCall", id: "glob-4", name: "glob", arguments: { pattern: "d" } },
        ],
        stopReason: "toolUse",
      },
      { role: "toolResult", toolCallId: "glob-1", content: "a", isError: false },
      { role: "toolResult", toolCallId: "glob-2", content: "b", isError: false },
      { role: "toolResult", toolCallId: "glob-3", content: "c", isError: false },
      { role: "toolResult", toolCallId: "glob-4", content: "d", isError: false },
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "grep-1", name: "grep", arguments: { pattern: "slash" } },
          { type: "toolCall", id: "grep-2", name: "grep", arguments: { pattern: "copy" } },
        ],
        stopReason: "toolUse",
      },
      { role: "toolResult", toolCallId: "grep-1", content: "hit", isError: false },
      { role: "toolResult", toolCallId: "grep-2", content: "hit2", isError: false },
    ];

    const { composedMessages } = composeContext({
      systemPrompt: "",
      memory: { summary: "" },
      history,
      model: trimModel,
      options: { recentToolResultsMax: 1 },
    });
    expect(composedMessages.filter((m) => m.role === "toolResult").map((m) => (m.role === "toolResult" ? m.toolCallId : ""))).toEqual([
      "grep-1",
      "grep-2",
    ]);
    expect(composedMessages.some((m) => m.role === "user" && m.content.includes("slash command"))).toBe(true);
  });

  test("replays full turn history before any compression", () => {
    const userPrompt =
      "Add orca git commit and /commit to the agent TUI with auto-generated messages from git diff.";
    const history: Message[] = [{ role: "user", content: userPrompt }];

    for (let round = 0; round < 12; round++) {
      history.push({
        role: "assistant",
        content: [{ type: "toolCall", id: `call-${round}`, name: "read", arguments: { path: `f${round}.ts` } }],
        stopReason: "toolUse",
      });
      history.push({ role: "toolResult", toolCallId: `call-${round}`, content: `contents-${round}`, isError: false });
    }

    const { composedMessages } = composeContext({
      systemPrompt: "",
      memory: { summary: "" },
      history,
      model,
    });

    expect(composedMessages.some((m) => m.role === "user" && m.content === userPrompt)).toBe(true);
    expect(composedMessages.filter((m) => m.role === "user")).toHaveLength(1);
    expect(composedMessages[0]?.content).not.toContain(PROGRESS_SO_FAR_HEADER);
  });

  test("after compression: anchor, progress recap, then append-only suffix", () => {
    const history: Message[] = [
      { role: "user", content: "old — folded into memory" },
      { role: "assistant", content: [{ type: "text", text: "prior turn" }], stopReason: "stop" },
      { role: "user", content: "build commit feature" },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "r1", name: "read", arguments: {} }],
        stopReason: "toolUse",
      },
      { role: "toolResult", toolCallId: "r1", content: "file", isError: false },
      { role: "assistant", content: [{ type: "text", text: "still in suffix" }], stopReason: "stop" },
    ];

    const { composedMessages } = composeContext({
      systemPrompt: "",
      memory: {
        summary: "Prior work summarized.",
        sessionUserPrompt: "build commit feature",
        turnUserPrompt: "build commit feature",
        turnAnchorIndex: 2,
        lastFoldedMessageCount: 4,
      },
      history,
      model,
    });

    expect(composedMessages[0]).toEqual({ role: "user", content: "build commit feature" });
    expect(composedMessages[1]?.content).toContain(PROGRESS_SO_FAR_HEADER);
    expect(composedMessages.some((m) => m.role === "user" && m.content.includes("old — folded"))).toBe(false);
    expect(
      composedMessages.some(
        (m) => m.role === "assistant" && m.content.some((b) => b.type === "text" && b.text === "still in suffix"),
      ),
    ).toBe(true);
  });

  test("follow-up turn without summary still includes prior turn work", () => {
    const history: Message[] = [
      { role: "user", content: "build commit feature" },
      { role: "assistant", content: [{ type: "text", text: "Implemented commit.ts and /commit." }], stopReason: "stop" },
      { role: "user", content: "make it nicer" },
    ];

    const { composedMessages } = composeContext({
      systemPrompt: "",
      memory: {
        summary: "",
        sessionUserPrompt: "build commit feature",
        sessionAnchorIndex: 0,
        turnUserPrompt: "make it nicer",
        turnAnchorIndex: 2,
        lastFoldedMessageCount: 3,
      },
      history,
      model,
    });

    expect(composedMessages.some((m) => m.role === "assistant" && m.content.some((b) => b.type === "text" && b.text.includes("commit.ts")))).toBe(
      true,
    );
    expect(composedMessages.some((m) => m.role === "user" && m.content === "make it nicer")).toBe(true);
  });

  test("follow-up turn shows session goal and turn steer separately", () => {
    const history: Message[] = [
      { role: "user", content: "build commit feature" },
      { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" },
      { role: "user", content: "add tests" },
    ];

    const { composedMessages } = composeContext({
      systemPrompt: "",
      memory: {
        summary: "Implemented commit command.",
        sessionUserPrompt: "build commit feature",
        turnUserPrompt: "add tests",
        turnAnchorIndex: 2,
        lastFoldedMessageCount: 3,
      },
      history,
      model,
    });

    expect(composedMessages[0]?.content).toBe(`${SESSION_GOAL_HEADER}\nbuild commit feature`);
    expect(composedMessages[1]?.content).toBe(`${TURN_STEER_HEADER}\nadd tests`);
    expect(composedMessages[2]?.content).toContain(PROGRESS_SO_FAR_HEADER);
    expect(composedMessages.some((m) => m.content === "build commit feature" && !m.content.startsWith("#"))).toBe(false);
  });

  test("new turn with prior memory uses structured layout without re-sending old turns", () => {
    const history: Message[] = [
      { role: "user", content: "turn 1" },
      { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" },
      { role: "user", content: "add tests" },
    ];

    const { composedMessages } = composeContext({
      systemPrompt: "",
      memory: {
        summary: "Built commit feature.",
        sessionUserPrompt: "build commit feature",
        turnUserPrompt: "add tests",
        turnAnchorIndex: 2,
        lastFoldedMessageCount: 3,
      },
      history,
      model,
    });

    expect(composedMessages[0]?.content).toContain("build commit feature");
    expect(composedMessages.some((m) => m.role === "user" && m.content === "turn 1")).toBe(false);
    expect(composedMessages.some((m) => m.role === "user" && m.content.includes("Session memory"))).toBe(false);
    expect(composedMessages.some((m) => m.role === "user" && m.content.includes(PROGRESS_SO_FAR_HEADER))).toBe(true);
  });

  test("second compression keeps same anchor and replaces progress recap", () => {
    const anchor = "build commit feature";
    const history: Message[] = [
      { role: "user", content: anchor },
      ...Array.from({ length: 15 }, (_, i) => [
        {
          role: "assistant" as const,
          content: [{ type: "toolCall" as const, id: `a-${i}`, name: "read", arguments: {} }],
          stopReason: "toolUse" as const,
        },
        { role: "toolResult" as const, toolCallId: `a-${i}`, content: `out-${i}`, isError: false },
      ]).flat(),
      { role: "assistant", content: [{ type: "text", text: "latest" }], stopReason: "stop" },
    ];

    const firstSummary = "Read 5 files. Found App.tsx.";
    const secondSummary = "Read 10 files. Found App.tsx and git.ts.";

    const afterFirst = composeContext({
      systemPrompt: "",
      memory: {
        summary: firstSummary,
        sessionUserPrompt: anchor,
        turnUserPrompt: anchor,
        turnAnchorIndex: 0,
        lastFoldedMessageCount: 6,
      },
      history,
      model,
    });

    const afterSecond = composeContext({
      systemPrompt: "",
      memory: {
        summary: secondSummary,
        sessionUserPrompt: anchor,
        turnUserPrompt: anchor,
        turnAnchorIndex: 0,
        lastFoldedMessageCount: 12,
      },
      history,
      model,
    });

    expect(afterFirst.composedMessages[0]?.content).toBe(anchor);
    expect(afterSecond.composedMessages[0]?.content).toBe(anchor);
    expect(afterFirst.composedMessages[1]?.content).toBe(formatProgressMessage(firstSummary));
    expect(afterSecond.composedMessages[1]?.content).toBe(formatProgressMessage(secondSummary));
  });

  test("\"Build\" (fresh context): a reset at message N excludes everything before it", () => {
    // Shaped exactly like `AgentSession.resetContext()` (`{ summary: "" }`) followed by
    // one `runTurn()` for the plan message — the anchor/fold fields runTurn would have
    // set, without needing to drive a real provider through it.
    const history: Message[] = [
      { role: "user", content: "investigate the bug" },
      { role: "assistant", content: [{ type: "text", text: "found it" }], stopReason: "stop" },
      { role: "user", content: "Execute the following plan:\n\n1. Fix it" },
    ];

    const { composedMessages } = composeContext({
      systemPrompt: "",
      memory: {
        summary: "",
        sessionUserPrompt: "Execute the following plan:\n\n1. Fix it",
        sessionAnchorIndex: 2,
        turnUserPrompt: "Execute the following plan:\n\n1. Fix it",
        turnAnchorIndex: 2,
        lastFoldedMessageCount: 3,
      },
      history,
      model,
    });

    expect(composedMessages).toEqual([
      { role: "user", content: "Execute the following plan:\n\n1. Fix it" },
    ]);
  });

  test("\"Build\" (fresh context): a later turn still excludes pre-reset history", () => {
    const history: Message[] = [
      { role: "user", content: "investigate the bug" },
      { role: "assistant", content: [{ type: "text", text: "found it" }], stopReason: "stop" },
      { role: "user", content: "Execute the following plan:\n\n1. Fix it" },
      { role: "assistant", content: [{ type: "text", text: "on it" }], stopReason: "stop" },
      { role: "user", content: "continue" },
    ];

    const { composedMessages } = composeContext({
      systemPrompt: "",
      memory: {
        summary: "",
        sessionUserPrompt: "Execute the following plan:\n\n1. Fix it",
        sessionAnchorIndex: 2,
        turnUserPrompt: "continue",
        turnAnchorIndex: 4,
        lastFoldedMessageCount: 3,
      },
      history,
      model,
    });

    expect(composedMessages.some((m) => m.role === "user" && m.content === "investigate the bug")).toBe(false);
    expect(composedMessages[0]?.content).toBe("Execute the following plan:\n\n1. Fix it");
    expect(composedMessages.at(-1)?.content).toBe("continue");
  });
});

function assistantToolCallCount(msg: Message): number {
  if (msg.role !== "assistant") return 0;
  return msg.content.filter((b) => b.type === "toolCall").length;
}

function toolCallIds(msg: Message): string[] {
  if (msg.role !== "assistant") return [];
  return msg.content.filter((b) => b.type === "toolCall").map((b) => (b as { id: string }).id);
}
