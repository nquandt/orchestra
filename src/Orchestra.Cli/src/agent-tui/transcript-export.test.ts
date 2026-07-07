import { describe, expect, test } from "bun:test";
import { latestAssistantText, rawTranscript, simplifiedTranscript } from "./transcript-export.js";
import type { TranscriptState } from "@orchestra/agent-client";

const base: TranscriptState = {
  messages: [
    { id: "1", role: "user", content: "hi", timestamp: 1 },
    { id: "2", role: "assistant", content: "hello", timestamp: 2 },
    { id: "3", role: "tool", content: "output", toolName: "glob", timestamp: 3 },
    { id: "4", role: "assistant", content: "done", timestamp: 4 },
  ],
  status: "idle",
  currentTurnId: 1,
};

describe("transcript-export", () => {
  test("latestAssistantText returns most recent assistant message", () => {
    expect(latestAssistantText(base.messages)).toBe("done");
  });

  test("simplifiedTranscript omits tools", () => {
    expect(simplifiedTranscript(base)).toContain("You: hi");
    expect(simplifiedTranscript(base)).toContain("Assistant: done");
    expect(simplifiedTranscript(base)).not.toContain("glob");
  });

  test("rawTranscript includes tools", () => {
    expect(rawTranscript(base)).toContain("[tool:glob]");
  });
});
