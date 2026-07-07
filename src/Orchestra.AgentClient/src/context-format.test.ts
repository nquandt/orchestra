import { describe, expect, test } from "bun:test";
import { formatCompactionMessage, formatContextUsage } from "./context-format.js";

describe("context-format", () => {
  test("formatContextUsage shows estimate and percent", () => {
    expect(formatContextUsage({ estimatedTokens: 48_000, contextWindow: 128_000, recentIncludedCount: 6 })).toBe(
      "ctx 48k/128k (38%)",
    );
  });

  test("formatCompactionMessage describes fold", () => {
    expect(formatCompactionMessage(18, 3200)).toContain("folded 18 messages");
    expect(formatCompactionMessage(1, 500)).toContain("folded 1 message");
  });
});
