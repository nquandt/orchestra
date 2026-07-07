import { describe, expect, test } from "bun:test";
import type { Message } from "../types.js";
import { estimateMessagesTokens, estimateTextTokens, suffixStartForTokenBudget } from "./estimate.js";

describe("estimate", () => {
  test("estimateTextTokens uses chars/4", () => {
    expect(estimateTextTokens("abcd")).toBe(1);
    expect(estimateTextTokens("a".repeat(100))).toBe(25);
  });

  test("suffixStartForTokenBudget advances past bulky tool results", () => {
    const messages: Message[] = [
      { role: "assistant", content: [{ type: "toolCall", id: "1", name: "read", arguments: {} }], stopReason: "toolUse" },
      { role: "toolResult", toolCallId: "1", content: "x".repeat(40_000), isError: false },
      { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop" },
    ];
    const start = suffixStartForTokenBudget(messages, 500);
    expect(start).toBeGreaterThan(0);
    expect(estimateMessagesTokens(messages.slice(start))).toBeLessThanOrEqual(500);
  });
});
