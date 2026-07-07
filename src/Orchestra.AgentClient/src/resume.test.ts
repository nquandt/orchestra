import { describe, expect, test } from "bun:test";
import { rehydrateHistoryFromEvents } from "./resume.js";
import type { HarnessEvent } from "@orchestra/harness";

describe("rehydrateHistoryFromEvents", () => {
  test("rebuilds user, assistant, and tool messages in order", () => {
    const events: HarnessEvent[] = [
      { type: "user.message", content: "hello", timestamp: 1 },
      {
        type: "message_end",
        turnId: 1,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Hi there" }],
          stopReason: "stop",
        },
      },
      {
        type: "message_end",
        turnId: 1,
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Checking" },
            { type: "toolCall", id: "call-1", name: "Read", arguments: { path: "a.ts" } },
          ],
          stopReason: "toolUse",
        },
      },
      {
        type: "tool_execution_end",
        turnId: 1,
        toolCallId: "call-1",
        toolName: "Read",
        result: "file contents",
        isError: false,
        timestamp: 2,
      },
    ];

    const history = rehydrateHistoryFromEvents(events);
    expect(history).toHaveLength(4);
    expect(history[0]).toEqual({ role: "user", content: "hello" });
    expect(history[1].role).toBe("assistant");
    expect(history[2].role).toBe("assistant");
    expect(history[3]).toEqual({
      role: "toolResult",
      toolCallId: "call-1",
      content: "file contents",
      isError: false,
    });
  });

  test("rehydrates user messages sent via /continue verbatim", () => {
    const continuation =
      "Continue the active task from this session. Do NOT start unrelated exploration.\n\nSession goal:\nFix tests";
    const events: HarnessEvent[] = [
      { type: "user.message", content: continuation, timestamp: 1 },
    ];
    const history = rehydrateHistoryFromEvents(events);
    expect(history[0]).toEqual({ role: "user", content: continuation });
  });
});
